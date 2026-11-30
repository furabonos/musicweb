import { compareKey } from '@musicweb/shared';
import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { SourceUnavailableError } from '../adapters/music-http.js';
import type { RecordingCandidate } from '../adapters/musicbrainz.js';
import { BudgetExceededError } from '../core/budget.js';
import { songKey } from '../core/catalog.js';
import type { EventSink } from '../core/events.js';
import { errName, isOutage } from '../core/jobErrors.js';
import { exactRecording } from '../core/linkInput.js';
import { addOpsLog } from '../core/opsLog.js';
import { assertEnabled, KillSwitchError, type ServiceCounter } from '../core/runtimeConfig.js';

/**
 * 밤 다시 대조 (SPEC 4.4 "매일 밤 추가 작업" 4, T39, D-065).
 *
 * - 대상: 정보가 적은 곡(`lowInfo`)의 사용자가 확인한 이름(`private/label`). 다음 대조 시각(`nextMatchAt`)이 지난 것을
 *   오래된 순으로 하룻밤 상한만큼(곡이 많아도 모두 차례가 온다). 시도하면 다음 날로 미루고, 그만두면 시각을 지워 빠진다.
 * - MusicBrainz에서 제목·아티스트가 모두 같은 녹음을 찾는다(주소로 넣기와 같은 기준).
 * - 찾으면 보통 곡이 된다: 곡 문서 `songs/{MBID}`(없으면 MusicBrainz 값으로 만듦)로 연결을 옮기고,
 *   정보가 적은 곡 문서에는 `mergedInto`만 남긴다(이 곡을 기준 곡으로 쓴 재생목록이 새 곡을 보여 주게).
 *   확인한 이름은 더 필요 없어 지운다. 그 아티스트 숫자 묶음에 "다시 계산 필요"를 알린다(태그·숫자 묶음은 미리 계산이 채움).
 * - 처음 넣은 지 30일 동안 못 찾으면 그만 찾는다(`gaveUp`). 이름은 정보가 적은 곡의 후보 찾기(T38)에 계속 쓴다.
 * - 긴급 정지 ingest·음악 데이터 호출 한도를 따른다. 운영 일지·이벤트에는 이름 없이 개수만 남긴다.
 */
export const REMATCH_LIMITS = {
  /** 하룻밤 다시 찾을 곡 수 */
  maxSongs: 50,
  /** 처음 넣은 뒤 이 날수 동안 못 찾으면 그만 */
  giveUpDays: 30,
  /** 다음 대조 시각이 없는 옛 문서(T39 전에 넣은 곡)를 채우려고 살펴볼 정보가 적은 곡 수 */
  scan: 300,
};
const DAY_MS = 24 * 60 * 60 * 1000;

export interface RematchDeps {
  db: Firestore;
  events: EventSink;
  mb: {
    searchRecordings(artist: string, title: string, limit?: number): Promise<RecordingCandidate[]>;
  };
  now?: () => Date;
  limits?: Partial<typeof REMATCH_LIMITS>;
  deadlineMs?: number;
  clock?: () => number;
}

export interface RematchSummary {
  stoppedBy: 'limit' | 'killSwitch' | 'outage' | 'deadline' | null;
  tried: number;
  found: number;
  gaveUp: number;
  failed: number;
}

const toDate = (v: unknown): Date | null => (v instanceof Timestamp ? v.toDate() : null);

export async function runRematch(deps: RematchDeps): Promise<RematchSummary> {
  const { db, events } = deps;
  const L = { ...REMATCH_LIMITS, ...deps.limits };
  const now = (deps.now ?? (() => new Date()))();
  const clock = deps.clock ?? Date.now;
  const summary: RematchSummary = { stoppedBy: null, tried: 0, found: 0, gaveUp: 0, failed: 0 };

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
  await events.record({ type: 'job_started', attrs: { job: 'rematch' }, outcome: 'ok' });

  await backfillNextMatch(db, L.scan, now);
  const due = (
    await db
      .collectionGroup('private')
      .where('nextMatchAt', '<=', Timestamp.fromDate(now))
      .orderBy('nextMatchAt')
      .limit(L.maxSongs)
      .get()
  ).docs.flatMap((label) => {
    const song = label.ref.parent.parent;
    return label.id === 'label' && song?.path.startsWith('songs/') ? [{ id: song.id, label }] : [];
  });
  const tomorrow = Timestamp.fromMillis(now.getTime() + DAY_MS);

  for (const { id, label } of due) {
    if (deps.deadlineMs !== undefined && clock() >= deps.deadlineMs) {
      summary.stoppedBy = 'deadline';
      break;
    }
    const firstSeen = toDate(label.get('firstSeenAt')) ?? now;
    if (now.getTime() - firstSeen.getTime() >= L.giveUpDays * DAY_MS) {
      summary.gaveUp++;
      await label.ref.update({
        gaveUp: true,
        lastMatchTryAt: Timestamp.fromDate(now),
        nextMatchAt: FieldValue.delete(),
      });
      continue;
    }
    const names = {
      artist: String(label.get('artist') ?? '').trim(),
      title: String(label.get('title') ?? '').trim(),
    };
    try {
      summary.tried++;
      const found =
        names.artist && names.title
          ? exactRecording(await deps.mb.searchRecordings(names.artist, names.title, 5), names)
          : null;
      if (!found) {
        await label.ref.update({ lastMatchTryAt: Timestamp.fromDate(now), nextMatchAt: tomorrow });
        continue;
      }
      await promote(db, id, found, now);
      summary.found++;
    } catch (err) {
      if (err instanceof BudgetExceededError) {
        summary.tried--;
        summary.stoppedBy = 'limit';
        await events.record({
          type: 'limit_reached',
          attrs: { scope: err.scope, counter: err.counter as ServiceCounter },
          outcome: 'rejected',
        });
        break;
      }
      if (isOutage(err)) {
        summary.tried--;
        summary.stoppedBy = 'outage';
        const source = err instanceof SourceUnavailableError ? err.source : 'unknown';
        await events.record({
          type: 'error',
          attrs: { code: errName(err), where: `rematch.${source}` },
          outcome: 'error',
        });
        break;
      }
      summary.failed++;
      await events.record({
        type: 'error',
        attrs: { code: errName(err), where: 'rematch.song' },
        outcome: 'error',
      });
    }
  }

  const stop =
    summary.stoppedBy === 'limit'
      ? ' Stopped: daily music data limit reached.'
      : summary.stoppedBy === 'outage'
        ? ' Stopped because a music data source was down.'
        : summary.stoppedBy === 'deadline'
          ? ' Stopped at the time limit; continues tomorrow.'
          : '';
  await addOpsLog(db, {
    kind: summary.failed ? 'job_failed' : summary.stoppedBy === 'limit' ? 'limit' : 'job',
    message: `Re-match low-info songs: ${summary.tried} tried, ${summary.found} found in music data, ${summary.gaveUp} given up after 30 days, ${summary.failed} failed.${stop}`,
  });
  await events.record({
    type: 'job_finished',
    attrs: { job: 'rematch', processed: summary.tried, failed: summary.failed },
    outcome: summary.failed && !summary.found ? 'error' : summary.stoppedBy ? 'rejected' : 'ok',
  });
  return summary;
}

/**
 * 정보가 적은 곡을 찾은 녹음의 곡 문서로 옮긴다(한 트랜잭션). 곡 문서는 MBID가 ID라는 규칙을 지킨다.
 * 이미 다른 곡에 같은 영상이 연결돼 있으면 그 연결은 옮기지 않고 지운다.
 */
async function promote(db: Firestore, lowId: string, found: RecordingCandidate, now: Date) {
  const lowRef = db.doc(`songs/${lowId}`);
  const target = db.doc(`songs/${found.mbid}`);
  await db.runTransaction(async (tx) => {
    // 연결 목록도 트랜잭션 안에서 읽는다(그 사이 더해진 연결을 놓치지 않게)
    const links = await tx.get(lowRef.collection('links'));
    const exists = (await tx.get(target)).exists;
    const vecRef = found.artistMbid ? db.doc(`artistVectors/${found.artistMbid}`) : null;
    const vecExists = vecRef ? (await tx.get(vecRef)).exists : true;
    const taken = await Promise.all(
      links.docs.map((l) => tx.get(target.collection('links').doc(l.id))),
    );
    if (!exists)
      tx.set(target, {
        mbid: found.mbid,
        artist: found.artist,
        artistMbid: found.artistMbid,
        title: found.title,
        key: songKey(found.artist, found.title),
        titleKey: compareKey(found.title),
        releaseYear: found.firstReleaseYear,
        source: 'rematch',
        updatedAt: FieldValue.serverTimestamp(),
      });
    links.docs.forEach((l, i) => {
      // 채널 수집 시각은 정보가 적은 곡 연결에만 둔다(SPEC 데이터 모델)
      const data = l.data();
      delete data.channelCollectedAt;
      if (!taken[i]?.exists) tx.set(target.collection('links').doc(l.id), data);
      tx.delete(l.ref);
    });
    tx.delete(lowRef.collection('private').doc('label'));
    // 이름·YouTube 데이터 없이 어디로 갔는지만 남긴다(이 곡을 기준 곡으로 쓴 재생목록이 따라감)
    tx.set(lowRef, {
      mbid: null,
      artist: '',
      title: '',
      artistMbid: null,
      releaseYear: null,
      lowInfo: false,
      mergedInto: found.mbid,
      source: 'user_link',
      updatedAt: FieldValue.serverTimestamp(),
    });
    // 미리 계산에 "다시 계산 필요"를 알린다. 문서가 없으면 computedAt null로 만들어 맨 앞 차례(수집과 같은 방식)
    if (vecRef) {
      tx.set(
        vecRef,
        { songsChangedAt: Timestamp.fromDate(now), ...(vecExists ? {} : { computedAt: null }) },
        { merge: true },
      );
    }
  });
}

/**
 * 다음 대조 시각이 없는 확인 이름 문서를 채운다(T39 전에 넣은 정보가 적은 곡). 그만둔 것은 두지 않는다.
 * 처음 넣은 시각으로 채워 오래된 것부터 차례가 온다
 */
async function backfillNextMatch(db: Firestore, scan: number, now: Date) {
  const songs = await db.collection('songs').where('lowInfo', '==', true).limit(scan).get();
  for (const song of songs.docs) {
    const label = await song.ref.collection('private').doc('label').get();
    if (!label.exists || label.get('gaveUp') === true || label.get('nextMatchAt') !== undefined)
      continue;
    const first = label.get('firstSeenAt') as unknown;
    await label.ref.update({
      nextMatchAt: first instanceof Timestamp ? first : Timestamp.fromDate(now),
      ...(label.get('nextChannelAt') === undefined
        ? { nextChannelAt: first instanceof Timestamp ? first : Timestamp.fromDate(now) }
        : {}),
    });
  }
}
