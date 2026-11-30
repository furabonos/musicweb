import { readFileSync } from 'node:fs';
import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it } from 'vitest';
import { parseRecordingSearch, type RecordingCandidate } from '../adapters/musicbrainz.js';
import { BudgetExceededError } from '../core/budget.js';
import { exactRecording } from '../core/linkInput.js';
import { getPlaylist } from '../core/playlists.js';
import { clearFirestore, DAY_MS, emulatorDb } from '../testing/emulator.js';
import { memoryEvents } from '../testing/music.js';
import { runRematch } from './rematch.js';

/** 밤 다시 대조 (SPEC 4.4, T39, D-065). MusicBrainz 검색은 녹화 응답(Karma Police) */
const db = emulatorDb();
beforeEach(clearFirestore);

const NOW = new Date('2026-11-26T10:10:00Z'); // 태평양 2026-11-26 02:10
const RADIOHEAD = 'a74b1b7f-71a5-4011-9441-d0b5e4122711';
const karma = parseRecordingSearch(
  JSON.parse(readFileSync('tests/fixtures/music/mb-recording-search-karma-police.json', 'utf8')),
);
const KARMA = exactRecording(karma, { artist: 'Radiohead', title: 'Karma Police' });

function mb(opts: { failWith?: Error } = {}) {
  const calls: string[] = [];
  return {
    calls,
    port: {
      searchRecordings: async (artist: string, title: string): Promise<RecordingCandidate[]> => {
        calls.push(`${artist}|${title}`);
        if (opts.failWith) throw opts.failWith;
        return artist.toLowerCase() === 'radiohead' ? karma : [];
      },
    },
  };
}

/** 주소로 넣은 정보가 적은 곡(연결 1개 + 확인한 이름) */
async function lowInfo(
  id: string,
  label: { artist: string; title: string },
  opts: { firstSeenDaysAgo?: number; triedDaysAgo?: number } = {},
) {
  const ref = db.doc(`songs/${id}`);
  await ref.set({
    mbid: null,
    artist: '',
    title: '',
    artistMbid: null,
    lowInfo: true,
    source: 'user_link',
  });
  await ref
    .collection('links')
    .doc(`v-${id}`)
    .set({
      videoId: `v-${id}`,
      kind: 'other',
      status: 'active',
      linkedBy: 'user_link',
      ytTitle: 'Some upload',
      channelId: 'UCsomeChannel0000000000',
      channelTitle: 'Some Channel',
      embeddable: true,
      madeForKids: false,
      durationSec: 200,
      verifiedAt: Timestamp.fromDate(NOW),
    });
  await ref
    .collection('private')
    .doc('label')
    .set({
      ...label,
      firstSeenAt: Timestamp.fromMillis(NOW.getTime() - (opts.firstSeenDaysAgo ?? 2) * DAY_MS),
      lastMatchTryAt: Timestamp.fromMillis(NOW.getTime() - (opts.triedDaysAgo ?? 1) * DAY_MS),
    });
}

const run = (port: ReturnType<typeof mb>['port']) => {
  const ev = memoryEvents();
  return { run: runRematch({ db, events: ev.sink, mb: port, now: () => NOW }), events: ev.events };
};

describe('runRematch', () => {
  it('찾으면 보통 곡이 된다: 곡 문서(MBID)로 연결을 옮기고, 정보가 적은 곡에는 합친 곳만, 확인 이름은 지움, 숫자 묶음 다시 계산 표시', async () => {
    if (!KARMA) throw new Error('fixture');
    await lowInfo('li-found', { artist: 'Radiohead', title: 'Karma Police' });
    await db.doc('playlists/pl1').set({
      ownerUid: 'u1',
      title: '',
      seed: { songId: 'li-found', artist: '', title: '', lowInfo: true },
      items: [],
      state: 'saved',
      locale: 'en',
      include: { live: false, cover: false, remix: false },
    });
    const m = mb();
    const summary = await run(m.port).run;
    expect(summary).toMatchObject({ stoppedBy: null, tried: 1, found: 1, gaveUp: 0, failed: 0 });

    const song = (await db.doc(`songs/${KARMA.mbid}`).get()).data();
    expect(song).toMatchObject({
      mbid: KARMA.mbid,
      artist: 'Radiohead',
      title: 'Karma Police',
      artistMbid: RADIOHEAD,
      key: 'radiohead|karma police',
      source: 'rematch',
    });
    const moved = (await db.doc(`songs/${KARMA.mbid}/links/v-li-found`).get()).data();
    expect(moved).toMatchObject({
      status: 'active',
      linkedBy: 'user_link',
      channelTitle: 'Some Channel',
    });
    expect((await db.collection('songs/li-found/links').get()).size).toBe(0);
    expect((await db.doc('songs/li-found/private/label').get()).exists).toBe(false);
    const left = (await db.doc('songs/li-found').get()).data();
    expect(left).toMatchObject({ lowInfo: false, mergedInto: KARMA.mbid, artist: '', title: '' });
    expect(JSON.stringify(left)).not.toMatch(/Some upload|Radiohead/);
    const vec = (await db.doc(`artistVectors/${RADIOHEAD}`).get()).data();
    expect(vec?.computedAt).toBeNull();
    expect(vec?.songsChangedAt).toBeInstanceOf(Timestamp);
    // 이 곡을 기준 곡으로 쓴 재생목록은 이제 곡 이름을 보여 준다
    expect((await getPlaylist(db, null, 'pl1', NOW)).seed).toEqual({
      artist: 'Radiohead',
      title: 'Karma Police',
    });
  });

  it('못 찾으면 시도 시각만, 30일 지나면 묻지 않고 그만, 오늘 시도한 것·그만둔 것은 건너뜀', async () => {
    await lowInfo('li-miss', { artist: 'Nobody Knows', title: 'Secret' });
    await lowInfo('li-old', { artist: 'Old Name', title: 'Old Song' }, { firstSeenDaysAgo: 31 });
    await lowInfo('li-today', { artist: 'Radiohead', title: 'Karma Police' }, { triedDaysAgo: 0 });
    const m = mb();
    const summary = await run(m.port).run;
    expect(summary).toMatchObject({ tried: 1, found: 0, gaveUp: 1 });
    expect(m.calls).toEqual(['Nobody Knows|Secret']);
    const miss = (await db.doc('songs/li-miss/private/label').get()).data();
    expect((miss?.lastMatchTryAt as Timestamp).toMillis()).toBe(NOW.getTime());
    expect((await db.doc('songs/li-miss').get()).get('lowInfo')).toBe(true);
    expect((await db.doc('songs/li-old/private/label').get()).get('gaveUp')).toBe(true);

    // 다음 날: 그만둔 곡은 다시 묻지 않는다
    const next = mb();
    const ev = memoryEvents();
    await runRematch({
      db,
      events: ev.sink,
      mb: next.port,
      now: () => new Date(NOW.getTime() + DAY_MS),
    });
    expect(next.calls).not.toContain('Old Name|Old Song');
    expect(next.calls).toContain('Radiohead|Karma Police');
  });

  it('긴급 정지면 호출 0건, 음악 데이터 한도면 멈추고 남긴다, 운영 일지에 이름 없음', async () => {
    await lowInfo('li-a', { artist: 'Radiohead', title: 'Karma Police' });
    await db.doc('config/runtime').set({ killSwitches: { ingest: false } });
    const off = mb();
    expect((await run(off.port).run).stoppedBy).toBe('killSwitch');
    expect(off.calls).toEqual([]);

    await db.doc('config/runtime').set({ killSwitches: { ingest: true } });
    const limited = mb({
      failWith: new BudgetExceededError('service', 'musicDataCalls', 20000, 20000, NOW),
    });
    const r = run(limited.port);
    expect(await r.run).toMatchObject({ stoppedBy: 'limit', tried: 0 });
    expect((await db.doc('songs/li-a').get()).get('lowInfo')).toBe(true);
    const log = await db.collection('opsLog').get();
    expect(log.docs.map((d) => String(d.get('message'))).join(' ')).not.toMatch(/Radiohead|Karma/);
  });
});
