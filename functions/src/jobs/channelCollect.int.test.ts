import { readFileSync } from 'node:fs';
import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it } from 'vitest';
import { parseRecordingSearch, type RecordingCandidate } from '../adapters/musicbrainz.js';
import type { UploadItem, VideoDetail } from '../adapters/youtube-read.js';
import { BudgetExceededError } from '../core/budget.js';
import { exactRecording } from '../core/linkInput.js';
import { clearFirestore, DAY_MS, emulatorDb } from '../testing/emulator.js';
import { memoryEvents } from '../testing/music.js';
import { runChannelCollect } from './channelCollect.js';

/** 밤 채널 수집 (SPEC 4.4, T39, D-065). YouTube·MusicBrainz는 가짜(호출을 센다) */
const db = emulatorDb();
beforeEach(clearFirestore);

const NOW = new Date('2026-11-26T10:17:00Z');
const CH = 'UCbeatChannel0000000001';
const CH2 = 'UCbeatChannel0000000002';
const karma = parseRecordingSearch(
  JSON.parse(readFileSync('tests/fixtures/music/mb-recording-search-karma-police.json', 'utf8')),
);
const KARMA = exactRecording(karma, { artist: 'Radiohead', title: 'Karma Police' });

const video = (id: string, title: string, over: Partial<VideoDetail> = {}): VideoDetail => ({
  videoId: id,
  title,
  channelId: CH,
  channelTitle: 'Beat Channel',
  description: 'DESCRIPTION-DO-NOT-STORE',
  durationSec: 240,
  publishedAt: '2026-11-20T00:00:00Z',
  embeddable: true,
  madeForKids: false,
  privacyStatus: 'public',
  categoryId: '10',
  ...over,
});
const VIDEOS: Record<string, VideoDetail> = {
  vKarma00001: video('vKarma00001', 'Radiohead - Karma Police'),
  vVlog000001: video('vVlog000001', 'Radiohead - Karma Police (studio vlog)', { categoryId: '22' }),
  vUnknown001: video('vUnknown001', 'Nobody - Unreleased Beat'),
  vNoEmbed001: video('vNoEmbed001', 'Radiohead - Karma Police', { embeddable: false }),
  vLinked0001: video('vLinked0001', 'Radiohead - Karma Police'),
};

function world(opts: { failVideos?: Error; uploadedAt?: string } = {}) {
  const calls: string[] = [];
  const items: UploadItem[] = Object.keys(VIDEOS).map((videoId) => ({
    videoId,
    publishedAt: opts.uploadedAt ?? '2026-11-20T00:00:00Z',
  }));
  return {
    calls,
    yt: {
      uploadsPlaylist: async (ch: string) => {
        calls.push(`channels:${ch}`);
        return `UU${ch.slice(2)}`;
      },
      uploadsPage: async (pl: string) => {
        calls.push(`playlistItems:${pl}`);
        return { items, nextPageToken: null };
      },
      videos: async (ids: string[]) => {
        calls.push(`videos:${ids.join(',')}`);
        if (opts.failVideos) throw opts.failVideos;
        return ids.flatMap((id) => (VIDEOS[id] ? [VIDEOS[id]] : []));
      },
    },
    mb: {
      searchRecordings: async (artist: string, title: string): Promise<RecordingCandidate[]> => {
        calls.push(`mb:${artist}|${title}`);
        return artist.toLowerCase() === 'radiohead' ? karma : [];
      },
    },
  };
}

async function lowInfo(id: string, channelId: string, collectedDaysAgo?: number) {
  const ref = db.doc(`songs/${id}`);
  await ref.set({ mbid: null, artist: '', title: '', lowInfo: true, source: 'user_link' });
  await ref
    .collection('private')
    .doc('label')
    .set({
      artist: 'Someone',
      title: 'Something',
      nextChannelAt: Timestamp.fromMillis(NOW.getTime() - (collectedDaysAgo ?? 10) * DAY_MS),
    });
  await ref
    .collection('links')
    .doc(`v-${id}`)
    .set({
      videoId: `v-${id}`,
      kind: 'other',
      status: 'active',
      linkedBy: 'user_link',
      ytTitle: 'Upload',
      channelId,
      channelTitle: 'Beat Channel',
      embeddable: true,
      madeForKids: false,
      durationSec: 200,
      verifiedAt: Timestamp.fromDate(NOW),
      ...(collectedDaysAgo === undefined
        ? {}
        : { channelCollectedAt: Timestamp.fromMillis(NOW.getTime() - collectedDaysAgo * DAY_MS) }),
    });
}

const run = (w: ReturnType<typeof world>, extra: Record<string, unknown> = {}, now = NOW) => {
  const ev = memoryEvents();
  return runChannelCollect({ db, events: ev.sink, yt: w.yt, mb: w.mb, now: () => now, ...extra });
};

describe('runChannelCollect', () => {
  it('정보가 적은 곡의 채널에서 음악 분류·재생 가능·새 영상만 보고, 음악 정보에서 찾은 곡만 넣는다(채널당 3단위)', async () => {
    if (!KARMA) throw new Error('fixture');
    await lowInfo('li-1', CH);
    await lowInfo('li-2', CH);
    await db
      .doc('songs/other/links/vLinked0001')
      .set({ videoId: 'vLinked0001', status: 'blocked' });
    const w = world();
    const summary = await run(w);
    expect(summary).toMatchObject({ stoppedBy: null, channels: 1, videosChecked: 2, added: 1 });
    // 채널 1개 = channels.list 1 + playlistItems 1 + videos 1 (이미 연결된 영상은 묻지 않음)
    expect(w.calls.filter((c) => !c.startsWith('mb:'))).toEqual([
      `channels:${CH}`,
      `playlistItems:UU${CH.slice(2)}`,
      'videos:vKarma00001,vVlog000001,vUnknown001,vNoEmbed001',
    ]);
    // 음악 분류·재생 가능한 것만 이름을 찾는다
    expect(w.calls.filter((c) => c.startsWith('mb:'))).toEqual([
      'mb:Radiohead|Karma Police',
      'mb:Nobody|Unreleased Beat',
    ]);
    const link = (await db.doc(`songs/${KARMA.mbid}/links/vKarma00001`).get()).data();
    expect(link).toMatchObject({
      status: 'active',
      linkedBy: 'channel',
      channelId: CH,
      channelTitle: 'Beat Channel',
    });
    expect(link?.verifiedAt).toBeInstanceOf(Timestamp);
    expect(JSON.stringify(link)).not.toContain('DESCRIPTION');
    expect((await db.doc(`songs/${KARMA.mbid}`).get()).get('source')).toBe('channel');
    // 못 찾은 영상으로 정보가 적은 곡을 만들지 않는다
    expect((await db.collection('songs').where('lowInfo', '==', true).get()).size).toBe(2);
    for (const id of ['li-1', 'li-2']) {
      const at = (await db.doc(`songs/${id}/links/v-${id}`).get()).get('channelCollectedAt');
      expect((at as Timestamp).toMillis()).toBe(NOW.getTime());
      const next = (await db.doc(`songs/${id}/private/label`).get()).get('nextChannelAt');
      expect((next as Timestamp).toMillis()).toBe(NOW.getTime() + DAY_MS);
    }

    // 다음 날: 같은 채널에 정보가 적은 곡이 새로 들어와도(수집 시각 없음) 지난 수집 뒤 새 영상이 없으면 묻지 않는다
    await lowInfo('li-3', CH, 0);
    const again = world();
    await run(again, {}, new Date(NOW.getTime() + DAY_MS));
    expect(again.calls.some((c) => c.startsWith('videos:') || c.startsWith('mb:'))).toBe(false);
  });

  it('하룻밤 채널 상한: 오래 수집하지 않은 채널부터', async () => {
    await lowInfo('li-new', CH, 1);
    await lowInfo('li-old', CH2, 5);
    const w = world({ uploadedAt: '2026-11-01T00:00:00Z' });
    await run(w, { limits: { maxChannels: 1 } });
    expect(w.calls.filter((c) => c.startsWith('channels:'))).toEqual([`channels:${CH2}`]);
  });

  it('긴급 정지면 호출 0건, YouTube 단위 한도면 멈추고 수집 시각을 남기지 않는다', async () => {
    await lowInfo('li-1', CH);
    await db.doc('config/runtime').set({ killSwitches: { ingest: false } });
    const off = world();
    expect((await run(off)).stoppedBy).toBe('killSwitch');
    expect(off.calls).toEqual([]);

    await db.doc('config/runtime').set({ killSwitches: { ingest: true } });
    const limited = world({
      failVideos: new BudgetExceededError('service', 'ytUnits', 9000, 9000, NOW),
    });
    expect(await run(limited)).toMatchObject({ stoppedBy: 'limit', channels: 0 });
    expect(
      (await db.doc('songs/li-1/links/v-li-1').get()).get('channelCollectedAt'),
    ).toBeUndefined();
  });

  it('채널당 영상 상한, 곡 목록 곡이지만 공식 영상이 아니면 연결하지 않음, 영상 하나가 실패해도 그 채널을 마친다', async () => {
    await lowInfo('li-1', CH);
    // 곡 목록에 이미 있는 곡(공식 채널은 다른 곳): 이 채널 영상은 공식이 아니라 연결하지 않는다
    await db.doc('songs/known').set({
      mbid: 'known',
      artist: 'Radiohead',
      title: 'Karma Police',
      key: 'radiohead|karma police',
      artistMbid: null,
    });
    const w = world();
    const capped = await run(w, { limits: { perChannel: 1 } });
    expect(w.calls.find((c) => c.startsWith('videos:'))).toBe('videos:vKarma00001');
    expect(capped).toMatchObject({ channels: 1, videosChecked: 1, added: 0 });
    expect((await db.collection('songs/known/links').get()).size).toBe(0);

    await clearFirestore();
    await lowInfo('li-1', CH);
    const broken = world();
    let n = 0;
    broken.mb.searchRecordings = async () => {
      n++;
      if (n === 1) throw new Error('unexpected');
      return [];
    };
    const r = await run(broken);
    // 문서를 비웠으니 vLinked0001도 새 영상: 음악 분류·재생 가능한 3개를 보고 첫 번째만 실패
    expect(r).toMatchObject({ stoppedBy: null, channels: 1, videosChecked: 3, failed: 1 });
    expect(
      (await db.doc('songs/li-1/links/v-li-1').get()).get('channelCollectedAt'),
    ).toBeInstanceOf(Timestamp);
  });

  it('연결이 모두 없어진 정보가 적은 곡은 대상에서 빠진다', async () => {
    await lowInfo('li-gone', CH);
    await db.doc('songs/li-gone/links/v-li-gone').update({ status: 'gone' });
    const w = world();
    expect(await run(w)).toMatchObject({ channels: 0 });
    expect(w.calls).toEqual([]);
    expect(
      (await db.doc('songs/li-gone/private/label').get()).get('nextChannelAt'),
    ).toBeUndefined();
  });
});
