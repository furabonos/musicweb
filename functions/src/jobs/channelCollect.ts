import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { SourceUnavailableError } from '../adapters/music-http.js';
import type { RecordingCandidate } from '../adapters/musicbrainz.js';
import type { UploadItem, VideoDetail } from '../adapters/youtube-read.js';
import { BudgetExceededError } from '../core/budget.js';
import type { EventSink } from '../core/events.js';
import { errName, isOutage } from '../core/jobErrors.js';
import { isMusicCategory, isPlayable, placeByNames, prefillNames } from '../core/linkInput.js';
import { addOpsLog } from '../core/opsLog.js';
import { assertEnabled, KillSwitchError, type ServiceCounter } from '../core/runtimeConfig.js';

/**
 * 밤 채널 수집 (SPEC 4.4 "매일 밤 추가 작업" 5, T39, D-065).
 *
 * - 대상 채널: 정보가 적은 곡(`lowInfo`)의 active 연결이 있는 채널. 확인 이름 문서의 다음 수집 시각(`nextChannelAt`)이
 *   지난 곡을 오래된 순으로 읽어(곡이 많아도 모두 차례가 옴) 그 채널들을 하룻밤 상한만큼. 수집하면 그 곡들을 다음 날로 미루고,
 *   active 연결이 없어진 곡은 시각을 지워 빠진다. 지난 수집 시각은 그 채널의 정보가 적은 곡 연결 문서(`channelCollectedAt`) 중
 *   가장 늦은 것(연결과 같이 30일 규칙으로 사라짐).
 * - 채널의 업로드 목록 최신 한 쪽(최대 50개, 1단위)에서 지난 수집 뒤에 올라온 영상만 본다(처음이면 그 쪽 전부,
 *   올린 날짜가 없는 항목도 본다 — 이미 연결된 영상은 묻지 않아 비용은 상한 안).
 *   이미 어느 곡에든 연결된 영상은 건너뛰고, 나머지를 videos.list(1단위)로 받아 공개·퍼가기 가능·분류 10(음악)만 남긴다.
 * - 제목 규칙으로 이름을 뽑아 주소로 넣기와 같은 순서(곡 목록 → MusicBrainz)로 찾는다. 찾은 곡만 넣는다.
 *   못 찾은 영상으로 정보가 적은 곡을 만들지 않는다: 이름이 사람이 확인한 것이 아니라 YouTube 제목에서 뽑은 것이라
 *   30일 넘게 둘 수 없고(YouTube 데이터), 같은 채널 곡(T38)은 음악 정보가 있는 곡이어야 쓸모가 있다.
 * - 긴급 정지 ingest·YouTube 단위·음악 데이터 호출 한도를 따른다. 운영 일지·이벤트에는 개수만 남긴다.
 */
export const CHANNEL_COLLECT_LIMITS = {
  /** 하룻밤 채널 수(SPEC 6.3) */
  maxChannels: 50,
  /** 채널당 볼 영상 수(SPEC 6.3) */
  perChannel: 50,
  /** 대상 채널을 고르려고 한 번에 읽을 정보가 적은 곡 수(다음 수집 시각이 오래된 순) */
  scan: 200,
};

export interface ChannelCollectDeps {
  db: Firestore;
  events: EventSink;
  yt: {
    uploadsPlaylist(channelId: string): Promise<string | null>;
    uploadsPage(
      playlistId: string,
      pageToken?: string,
    ): Promise<{ items: UploadItem[]; nextPageToken: string | null }>;
    videos(ids: string[]): Promise<VideoDetail[]>;
  };
  mb: {
    searchRecordings(artist: string, title: string, limit?: number): Promise<RecordingCandidate[]>;
  };
  now?: () => Date;
  limits?: Partial<typeof CHANNEL_COLLECT_LIMITS>;
  deadlineMs?: number;
  clock?: () => number;
}

export interface ChannelCollectSummary {
  stoppedBy: 'limit' | 'killSwitch' | 'outage' | 'deadline' | null;
  channels: number;
  videosChecked: number;
  added: number;
  failed: number;
}

interface Target {
  channelId: string;
  /** 지난 수집 시각(그 채널 연결 중 가장 늦은 것, 없으면 0 = 처음) */
  collectedAt: number;
  links: FirebaseFirestore.DocumentReference[];
  /** 이 채널 때문에 읽은 곡의 확인 이름 문서(수집하면 다음 날로 미룬다) */
  labels: FirebaseFirestore.DocumentReference[];
}

/** 다음 수집 시각이 지난 정보가 적은 곡의 채널(곡 순서 = 오래된 순) */
async function targets(db: Firestore, scan: number, now: Date): Promise<Target[]> {
  const labels = await db
    .collectionGroup('private')
    .where('nextChannelAt', '<=', Timestamp.fromDate(now))
    .orderBy('nextChannelAt')
    .limit(scan)
    .get();
  const byChannel = new Map<string, Target>();
  const orphan = db.batch();
  let orphans = 0;
  for (const label of labels.docs) {
    const song = label.ref.parent.parent;
    if (label.id !== 'label' || !song?.path.startsWith('songs/')) continue;
    const links = await song.collection('links').where('status', '==', 'active').get();
    const channels = links.docs.filter(
      (l) => typeof l.get('channelId') === 'string' && l.get('channelId'),
    );
    if (!channels.length) {
      // 연결이 없어진(정리된) 곡은 더 수집할 채널이 없다: 대상에서 뺀다
      orphan.update(label.ref, { nextChannelAt: FieldValue.delete() });
      orphans++;
      continue;
    }
    for (const l of channels) {
      const channelId = String(l.get('channelId'));
      const at = l.get('channelCollectedAt') as unknown;
      const ms = at instanceof Timestamp ? at.toMillis() : 0;
      const t = byChannel.get(channelId) ?? { channelId, collectedAt: ms, links: [], labels: [] };
      t.collectedAt = Math.max(t.collectedAt, ms);
      t.links.push(l.ref);
      if (!t.labels.some((r) => r.path === label.ref.path)) t.labels.push(label.ref);
      byChannel.set(channelId, t);
    }
  }
  if (orphans) await orphan.commit();
  return [...byChannel.values()];
}

/** 이미 어느 곡에든 연결된 영상(컬렉션 그룹 videoId, in은 30개씩) */
async function linkedVideos(db: Firestore, ids: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < ids.length; i += 30) {
    const snap = await db
      .collectionGroup('links')
      .where('videoId', 'in', ids.slice(i, i + 30))
      .get();
    for (const d of snap.docs) out.add(String(d.get('videoId')));
  }
  return out;
}

export async function runChannelCollect(deps: ChannelCollectDeps): Promise<ChannelCollectSummary> {
  const { db, events } = deps;
  const L = { ...CHANNEL_COLLECT_LIMITS, ...deps.limits };
  const now = (deps.now ?? (() => new Date()))();
  const clock = deps.clock ?? Date.now;
  const summary: ChannelCollectSummary = {
    stoppedBy: null,
    channels: 0,
    videosChecked: 0,
    added: 0,
    failed: 0,
  };
  const pastDeadline = () => deps.deadlineMs !== undefined && clock() >= deps.deadlineMs;

  try {
    await assertEnabled(db, 'ingest');
  } catch (err) {
    if (!(err instanceof KillSwitchError)) throw err;
    await events.record({
      type: 'kill_switch_blocked',
      attrs: { feature: 'ingest' },
      outcome: 'rejected',
    });
    return { ...summary, stoppedBy: 'killSwitch' };
  }
  await events.record({ type: 'job_started', attrs: { job: 'channelCollect' }, outcome: 'ok' });

  const list = (await targets(db, L.scan, now)).slice(0, L.maxChannels);
  const tomorrow = Timestamp.fromMillis(now.getTime() + 24 * 60 * 60 * 1000);
  channels: for (const t of list) {
    if (pastDeadline()) {
      summary.stoppedBy = 'deadline';
      break;
    }
    try {
      const uploads = await deps.yt.uploadsPlaylist(t.channelId);
      const page = uploads ? await deps.yt.uploadsPage(uploads) : { items: [] };
      // 지난 수집 뒤에 올라온 것만(날짜를 모르면 본다)
      const fresh = page.items
        .slice(0, L.perChannel)
        .filter(
          (i) => !t.collectedAt || !i.publishedAt || Date.parse(i.publishedAt) > t.collectedAt,
        );
      const known = await linkedVideos(
        db,
        fresh.map((i) => i.videoId),
      );
      const todo = fresh.map((i) => i.videoId).filter((id) => !known.has(id));
      const videos = todo.length
        ? (await deps.yt.videos(todo)).filter((v) => isPlayable(v) && isMusicCategory(v))
        : [];
      for (const v of videos) {
        if (pastDeadline()) {
          // 이 채널은 끝까지 못 봤다: 수집 시각을 남기지 않아 다음 밤에 다시 본다
          summary.stoppedBy = 'deadline';
          break channels;
        }
        summary.videosChecked++;
        // 영상 하나의 예상 못 한 오류는 그 영상만 건너뛴다(채널을 매일 밤 다시 돌지 않게). 한도·장애는 작업을 멈춘다
        const placed = await placeByNames(
          { db, mbSearch: (a, ti, n) => deps.mb.searchRecordings(a, ti, n) },
          {
            videoId: v.videoId,
            title: v.title,
            channelId: v.channelId,
            channelTitle: v.channelTitle,
            durationSec: v.durationSec,
            embeddable: v.embeddable,
            madeForKids: v.madeForKids,
          },
          prefillNames(v),
          { linkedBy: 'channel', source: 'channel', now },
        ).catch(async (err: unknown) => {
          if (err instanceof BudgetExceededError || isOutage(err)) throw err;
          summary.failed++;
          await events.record({
            type: 'error',
            attrs: { code: errName(err), where: 'channelCollect.video' },
            outcome: 'error',
          });
          return null;
        });
        // 연결까지 더한 영상만 센다(곡 목록에 있지만 공식 영상이 아니면 연결하지 않음)
        if (placed?.linked) summary.added++;
      }
      const batch = db.batch();
      for (const ref of t.links) batch.update(ref, { channelCollectedAt: Timestamp.fromDate(now) });
      for (const ref of t.labels) batch.update(ref, { nextChannelAt: tomorrow });
      await batch.commit();
      summary.channels++;
    } catch (err) {
      if (err instanceof BudgetExceededError) {
        summary.stoppedBy = 'limit';
        await events.record({
          type: 'limit_reached',
          attrs: { scope: err.scope, counter: err.counter as ServiceCounter },
          outcome: 'rejected',
        });
        break;
      }
      if (isOutage(err)) {
        summary.stoppedBy = 'outage';
        const source = err instanceof SourceUnavailableError ? err.source : 'unknown';
        await events.record({
          type: 'error',
          attrs: { code: errName(err), where: `channelCollect.${source}` },
          outcome: 'error',
        });
        break;
      }
      summary.failed++;
      await events.record({
        type: 'error',
        attrs: { code: errName(err), where: 'channelCollect.channel' },
        outcome: 'error',
      });
    }
  }

  const stop =
    summary.stoppedBy === 'limit'
      ? ' Stopped: daily YouTube or music data limit reached.'
      : summary.stoppedBy === 'outage'
        ? ' Stopped because a data source was down.'
        : summary.stoppedBy === 'deadline'
          ? ' Stopped at the time limit; continues tomorrow.'
          : '';
  await addOpsLog(db, {
    kind: summary.failed ? 'job_failed' : summary.stoppedBy === 'limit' ? 'limit' : 'job',
    message: `Channel collect: ${summary.channels} channels, ${summary.videosChecked} music videos checked, ${summary.added} linked to songs, ${summary.failed} failed.${stop}`,
  });
  await events.record({
    type: 'job_finished',
    attrs: { job: 'channelCollect', processed: summary.channels, failed: summary.failed },
    outcome: summary.failed && !summary.channels ? 'error' : summary.stoppedBy ? 'rejected' : 'ok',
  });
  return summary;
}
