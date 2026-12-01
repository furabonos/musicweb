import { beforeEach, describe, expect, it } from 'vitest';
import { DEMO_SEED } from '@musicweb/shared/demo';
import {
  callFunction,
  clearAuth,
  clearFirestore,
  emulatorDb,
  googleSignIn,
} from '../testing/emulator.js';
import { FAKE_FOUND_MBID } from '../dev/fakeWorld.js';
import { lowInfoSongId } from '../core/linkInput.js';
import { seedDemoCatalog } from '../testing/demoCatalog.js';
import { SUGGEST_LIMIT, suggestSongs } from './songs.js';

/** 곡 고르기 제안 (T33, D-049) */
const db = emulatorDb();
beforeEach(async () => {
  await clearFirestore();
  await seedDemoCatalog(db);
});

describe('songs-suggest', () => {
  it('아티스트 이름 앞부분·제목 앞부분으로 찾는다(대소문자·악센트 무시)', async () => {
    const byArtist = await suggestSongs(db, 'central');
    expect(byArtist.length).toBeGreaterThan(0);
    expect(byArtist.every((s) => s.artist.toLowerCase().includes('central'))).toBe(true);
    const byTitle = await suggestSongs(db, 'DOJ');
    expect(byTitle.map((s) => s.title)).toContain('Doja');
  });

  it('최대 10개, 두 글자 미만은 빈 목록', async () => {
    const batch = db.batch();
    for (let i = 0; i < 25; i++) {
      batch.set(db.doc(`songs/00000000-0000-4000-9000-${String(i).padStart(12, '0')}`), {
        mbid: `m${i}`,
        artist: 'Same Band',
        title: `Song ${i}`,
        key: `same band|song ${i}`,
        titleKey: `song ${i}`,
      });
    }
    await batch.commit();
    expect(await suggestSongs(db, 'same')).toHaveLength(SUGGEST_LIMIT);
    expect(await suggestSongs(db, 's')).toEqual([]);
  });

  it('정보가 적은 곡(lowInfo, mbid 없음)은 제안하지 않는다', async () => {
    await db.doc('songs/low1').set({
      mbid: null,
      lowInfo: true,
      artist: '',
      title: '',
      key: 'zzlow|x',
      titleKey: 'zzlow x',
    });
    await db.doc('songs/low2').set({
      mbid: 'x',
      lowInfo: true,
      artist: 'Zz',
      title: 'Low',
      key: 'zzlow|y',
      titleKey: 'zzlow y',
    });
    expect(await suggestSongs(db, 'zzlow')).toEqual([]);
  });

  it('callable: 로그인 없이 부르고, 51자는 거부', async () => {
    const ok = await callFunction('songs-suggest', { q: 'central' });
    expect((ok.result as { items: unknown[] }).items.length).toBeGreaterThan(0);
    const bad = await callFunction('songs-suggest', { q: 'x'.repeat(51) });
    expect(bad.error?.status).toBe('INVALID_ARGUMENT');
  });
});

describe('YouTube 주소로 기준 곡 (T36, SPEC 4.4, D-041)', () => {
  beforeEach(async () => {
    await clearAuth();
  });
  const check = (videoId: string, token?: string) =>
    callFunction('songs-checkLink', { videoId }, token);
  const add = (videoId: string, artist: string, title: string, token?: string) =>
    callFunction('songs-addFromLink', { videoId, artist, title }, token);
  const linksUsed = async (uid: string) => {
    const days = await db.collection(`users/${uid}/usage`).get();
    return days.docs.reduce((n, d) => n + Number(d.get('links') ?? 0), 0);
  };

  it('로그인·약관 동의가 필요하다', async () => {
    expect((await check('fakeMusic01')).error?.status).toBe('UNAUTHENTICATED');
    const { token } = await googleSignIn('new@example.com', { agree: false });
    expect((await check('fakeMusic01', token)).error?.details?.reason).toBe('consentRequired');
  });

  it('이미 곡 목록에 연결된 영상이면 그 곡(한도·YouTube 호출 없음)', async () => {
    const { token, uid } = await googleSignIn('a@example.com');
    const r = await check(DEMO_SEED.videoId, token);
    expect(r.result).toEqual({ status: 'known', songId: DEMO_SEED.mbid, lowInfo: false });
    expect(await linksUsed(uid)).toBe(0);
  });

  it('틀 수 없는 영상(퍼가기 불가)이면 not_music, 같은 영상을 하루 안에 다시 넣으면 한도를 다시 쓰지 않는다', async () => {
    const { token, uid } = await googleSignIn('b@example.com');
    expect((await check('fakeNoEmbed', token)).result).toEqual({ status: 'not_music' });
    expect((await check('fakeNoEmbed', token)).result).toEqual({ status: 'not_music' });
    expect(await linksUsed(uid)).toBe(1);
    expect((await add('fakeNoEmbed', 'Central Cee', 'Doja', token)).error?.details?.reason).toBe(
      'notMusic',
    );
  });

  it('YouTube 분류가 음악이 아니어도 이름으로 곡 목록·MusicBrainz에서 찾으면 받는다', async () => {
    const { token } = await googleSignIn('b2@example.com');
    expect((await check('fakeCat2201', token)).result).toMatchObject({
      status: 'confirm',
      artist: 'Central Cee',
      title: 'Doja',
    });
    expect((await add('fakeCat2201', 'Central Cee', 'Doja', token)).result).toEqual({
      songId: DEMO_SEED.mbid,
      lowInfo: false,
    });
    await check('fakeVlog001', token);
    expect((await add('fakeVlog001', 'Real Artist', 'Real Song', token)).result).toEqual({
      songId: FAKE_FOUND_MBID,
      lowInfo: false,
    });
  });

  it('분류가 음악이 아니고 이름으로도 못 찾으면 notFound: 곡을 만들지 않고 이벤트만', async () => {
    const { token } = await googleSignIn('b3@example.com');
    expect((await check('fakeVlog001', token)).result).toMatchObject({ status: 'confirm' });
    const r = await add('fakeVlog001', 'Some Vlogger', 'My weekend', token);
    expect(r.error?.details?.reason).toBe('notFound');
    expect((await db.doc(`songs/${lowInfoSongId('fakeVlog001')}`).get()).exists).toBe(false);
    expect(
      (await db.collectionGroup('links').where('videoId', '==', 'fakeVlog001').get()).size,
    ).toBe(0);
    const ev = await db.collection('events').where('type', '==', 'seed_unlisted').get();
    expect(ev.docs.map((d) => d.get('attrs.result'))).toContain('not_found');
  });

  it('하루 5번까지, 6번째 새 영상은 거부(limit·links)', async () => {
    const { token } = await googleSignIn('c@example.com');
    for (let i = 1; i <= 5; i++) {
      expect((await check(`zzzzzzzzzz${i}`, token)).error).toBeUndefined();
    }
    const sixth = await check('zzzzzzzzzz6', token);
    expect(sixth.error?.status).toBe('RESOURCE_EXHAUSTED');
    expect(sixth.error?.details).toMatchObject({
      reason: 'limit',
      scope: 'user',
      counter: 'links',
    });
  });

  it('확인 창 이름 → 곡 목록에 같은 이름이 있으면 그 곡, 그 곡으로 재생목록을 만든다', async () => {
    const { token } = await googleSignIn('d@example.com');
    const c = await check('fakeMusic01', token);
    expect(c.result).toMatchObject({
      status: 'confirm',
      videoId: 'fakeMusic01',
      artist: 'Central Cee',
      title: 'Doja',
      ytTitle: 'Central Cee - Doja (Official Video)',
    });
    const r = await add('fakeMusic01', 'Central Cee', 'Doja', token);
    expect(r.result).toEqual({ songId: DEMO_SEED.mbid, lowInfo: false });
    const made = await callFunction(
      'playlists-create',
      {
        seedSongId: DEMO_SEED.mbid,
        count: 5,
        include: { live: false, cover: false, remix: false },
        locale: 'en',
      },
      token,
    );
    expect(made.error).toBeUndefined();
  });

  it('MusicBrainz에서 찾으면 보통 곡 + 연결, 다시 넣으면 그 곡(known)', async () => {
    const { token } = await googleSignIn('e@example.com');
    expect((await check('fakeMusic03', token)).result).toMatchObject({ status: 'confirm' });
    const r = await add('fakeMusic03', 'Real Artist', 'Real Song', token);
    expect(r.result).toEqual({ songId: FAKE_FOUND_MBID, lowInfo: false });
    const song = (await db.doc(`songs/${FAKE_FOUND_MBID}`).get()).data();
    expect(song).toMatchObject({
      mbid: FAKE_FOUND_MBID,
      artist: 'Real Artist',
      source: 'user_link',
    });
    const link = (await db.doc(`songs/${FAKE_FOUND_MBID}/links/fakeMusic03`).get()).data();
    expect(link).toMatchObject({ status: 'active', linkedBy: 'user_link' });
    expect(JSON.stringify(link)).not.toContain('description');
    expect((await check('fakeMusic03', token)).result).toEqual({
      status: 'known',
      songId: FAKE_FOUND_MBID,
      lowInfo: false,
    });
    // 현황판 "요청으로 새로 추가된 곡"(T41): 새로 만들었을 때만 표시
    const seeded = async () =>
      (await db.collection('events').where('type', '==', 'seed_unlisted').get()).docs
        .map((d) => d.get('attrs') as Record<string, unknown>)
        .filter((a) => a.result === 'musicbrainz');
    expect(await seeded()).toEqual([{ path: 'link', result: 'musicbrainz', newSong: true }]);
    // MusicBrainz로 찾은 곡이 이미 곡 목록에 있으면(이름 키로는 안 잡히는 경우) 새 곡이 아니다
    await db.doc(`songs/${FAKE_FOUND_MBID}`).update({ key: 'other|key' });
    await db.doc(`songs/${FAKE_FOUND_MBID}/links/fakeMusic03`).delete();
    await db.doc('linkChecks/fakeMusic03').delete();
    expect((await check('fakeMusic03', token)).result).toMatchObject({ status: 'confirm' });
    await add('fakeMusic03', 'Real Artist', 'Real Song', token);
    expect(await seeded()).toContainEqual({ path: 'link', result: 'musicbrainz' });
  });

  it('못 찾으면 정보가 적은 곡: 공개 곡 문서에는 이름이 없고 확인 이름은 비공개 문서에만', async () => {
    const { token } = await googleSignIn('f@example.com');
    await check('fakeMusic02', token);
    const r = await add('fakeMusic02', 'Nobody Known', 'Mystery Song', token);
    const songId = lowInfoSongId('fakeMusic02');
    expect(r.result).toEqual({ songId, lowInfo: true });
    const song = (await db.doc(`songs/${songId}`).get()).data() ?? {};
    expect(song).toMatchObject({ mbid: null, lowInfo: true, artist: '', title: '' });
    expect(JSON.stringify(song)).not.toContain('Mystery');
    expect((await db.doc(`songs/${songId}/private/label`).get()).data()).toMatchObject({
      artist: 'Nobody Known',
      title: 'Mystery Song',
    });
    // 정보가 적은 곡도 기준 곡으로 만든다(T38). 이 채널·확인 이름에는 곡 목록의 이웃이 없어 0곡이고 모자람 안내
    const made = await callFunction(
      'playlists-create',
      {
        seedSongId: songId,
        count: 5,
        include: { live: false, cover: false, remix: false },
        locale: 'en',
      },
      token,
    );
    expect(made.error).toBeUndefined();
    expect(made.result).toMatchObject({
      ok: true,
      items: [],
      shortfall: { requested: 5, got: 0 },
      seed: { artist: '', title: '', lowInfo: { channelTitle: 'Nobody Known' } },
    });
  });

  it('음악 정보 서버 장애면 음악 영상은 정보가 적은 곡으로 넣고, 음악이 아닌 영상은 sourceDown (D-069)', async () => {
    const { token } = await googleSignIn('down@example.com');
    await check('fakeMusic02', token);
    const r = await add('fakeMusic02', 'Outage Artist', 'Any Song', token);
    expect(r.error).toBeUndefined();
    expect(r.result).toEqual({ songId: lowInfoSongId('fakeMusic02'), lowInfo: true });
    expect(
      (await db.doc(`songs/${lowInfoSongId('fakeMusic02')}/private/label`).get()).data(),
    ).toMatchObject({ artist: 'Outage Artist', title: 'Any Song' });
    const errors = await db.collection('events').where('type', '==', 'error').get();
    expect(errors.docs.map((d) => d.get('attrs.where'))).toContain('linkInput.musicData');

    await check('fakeVlog001', token);
    const v = await add('fakeVlog001', 'Outage Artist', 'My weekend', token);
    expect(v.error?.details?.reason).toBe('sourceDown');
    expect((await db.doc(`songs/${lowInfoSongId('fakeVlog001')}`).get()).exists).toBe(false);
  });

  it('영상 설명·태그는 확인 기록·곡·연결·비공개 이름 어디에도 없다, 이벤트는 경로·결과만', async () => {
    const { token, uid } = await googleSignIn('h@example.com');
    for (const [id, a, t] of [
      ['fakeMusic01', 'Central Cee', 'Doja'],
      ['fakeMusic02', 'Nobody Known', 'Mystery Song'],
      ['fakeMusic03', 'Real Artist', 'Real Song'],
    ] as const) {
      await check(id, token);
      expect((await add(id, a, t, token)).error).toBeUndefined();
    }
    const dump = async (col: string) =>
      JSON.stringify((await db.collectionGroup(col).get()).docs.map((d) => d.data()));
    for (const col of ['linkChecks', 'songs', 'links', 'private']) {
      const text = await dump(col);
      expect(text).not.toContain('FAKE-DESCRIPTION');
      expect(text).not.toContain('faketag');
    }
    const events = (await db.collection('events').where('type', '==', 'seed_unlisted').get()).docs;
    expect(events.map((e) => e.get('attrs.result')).sort()).toEqual([
      'catalog',
      'low_info',
      'musicbrainz',
    ]);
    const text = JSON.stringify(events.map((e) => e.data()));
    for (const secret of [uid, 'fakeMusic0', 'Mystery', 'Nobody', 'h@example.com']) {
      expect(text).not.toContain(secret);
    }
  });

  it('막힌·다른 곡 판정 연결이 있는 영상은 "아는 영상"이 아니다(확인 창으로)', async () => {
    const { token } = await googleSignIn('i@example.com');
    await db.doc(`songs/${DEMO_SEED.mbid}/links/fakeMusic01`).set({
      videoId: 'fakeMusic01',
      status: 'rejected',
      kind: 'other',
    });
    expect((await check('fakeMusic01', token)).result).toMatchObject({ status: 'confirm' });
  });

  it('곡 연결 규칙이 빼는 영상(반응 영상)은 정보가 적은 곡으로도 넣지 않는다', async () => {
    const { token } = await googleSignIn('j@example.com');
    expect((await check('fakeReact01', token)).result).toMatchObject({ status: 'confirm' });
    const r = await add('fakeReact01', 'Nobody Known', 'Mystery Song', token);
    expect(r.error?.details?.reason).toBe('notMusic');
    expect(
      (await db.collectionGroup('links').where('videoId', '==', 'fakeReact01').get()).size,
    ).toBe(0);
  });

  it('하루가 지나면 다시 물어 한도를 쓰고, 그 전 확인으로는 넣을 수 없다', async () => {
    const { token, uid } = await googleSignIn('k@example.com');
    await check('fakeMusic02', token);
    expect(await linksUsed(uid)).toBe(1);
    const old = new Date(Date.now() - 25 * 3600 * 1000);
    await db.doc('linkChecks/fakeMusic02').update({ checkedAt: old });
    expect(
      (await add('fakeMusic02', 'Nobody Known', 'Mystery Song', token)).error?.details?.reason,
    ).toBe('linkExpired');
    await check('fakeMusic02', token);
    expect(await linksUsed(uid)).toBe(2);
  });

  it('확인 단계 없이 넣기는 linkExpired, 잘못된 입력은 INVALID_ARGUMENT', async () => {
    const { token } = await googleSignIn('g@example.com');
    expect((await add('fakeMusic01', 'A', 'B', token)).error?.details?.reason).toBe('linkExpired');
    for (const data of [{ videoId: 'short' }, { videoId: 'fakeMusic01', extra: 1 }]) {
      expect((await callFunction('songs-checkLink', data, token)).error?.status).toBe(
        'INVALID_ARGUMENT',
      );
    }
    await check('fakeMusic01', token);
    expect((await add('fakeMusic01', '  ', 'Doja', token)).error?.status).toBe('INVALID_ARGUMENT');
    expect((await add('fakeMusic01', 'x'.repeat(201), 'Doja', token)).error?.status).toBe(
      'INVALID_ARGUMENT',
    );
  });
});

describe('이름으로 YouTube 검색해 기준 곡 고르기 (T37, SPEC 4.4)', () => {
  beforeEach(async () => {
    await clearAuth();
  });
  const search = (artist: string, title: string, token?: string) =>
    callFunction('songs-searchSeed', { artist, title }, token);
  const usage = async (uid: string, field: string) => {
    const days = await db.collection(`users/${uid}/usage`).get();
    return days.docs.reduce((n, d) => n + Number(d.get(field) ?? 0), 0);
  };
  const serviceUsed = async (field: string) => {
    const days = await db.collection('usage').get();
    return days.docs.reduce((n, d) => n + Number(d.get(field) ?? 0), 0);
  };

  it('로그인·동의가 필요하고, 곡 목록에 있으면 검색 0회로 그 곡', async () => {
    expect((await search('Central Cee', 'Doja')).error?.status).toBe('UNAUTHENTICATED');
    const { token, uid } = await googleSignIn('s1@example.com');
    expect((await search('Central Cee', 'Doja', token)).result).toEqual({
      status: 'known',
      songId: DEMO_SEED.mbid,
    });
    expect(await usage(uid, 'searches')).toBe(0);
    expect(await serviceUsed('ytSearchSeed')).toBe(0);
  });

  it('검색 1회(기준 곡 몫·사용자 검색 한도)로 틀 수 있는 상위 5개, 고르면 주소 한도를 쓰지 않고 확인 창', async () => {
    const { token, uid } = await googleSignIn('s2@example.com');
    const r = await search('Unlisted Singer', 'Hidden Track', token);
    expect(r.error).toBeUndefined();
    const out = r.result as { status: string; items: { videoId: string }[] };
    expect(out.status).toBe('results');
    expect(out.items.map((i) => i.videoId)).toEqual([
      'fakeSrch001',
      'fakeSrch002',
      'fakeSrch003',
      'fakeSrch004',
      'fakeSrch005',
    ]);
    expect(await usage(uid, 'searches')).toBe(1);
    expect(await serviceUsed('ytSearchSeed')).toBe(1);
    expect(await serviceUsed('ytSearchCandidate')).toBe(0);
    const check = await callFunction('songs-checkLink', { videoId: 'fakeSrch001' }, token);
    expect(check.result).toMatchObject({ status: 'confirm', videoId: 'fakeSrch001' });
    expect(await usage(uid, 'links')).toBe(0);
    const events = await db.collection('events').where('type', '==', 'seed_unlisted').get();
    expect(events.docs.map((d) => d.get('attrs'))).toContainEqual({
      path: 'search',
      result: 'results',
    });
    expect(JSON.stringify(events.docs.map((d) => d.data()))).not.toMatch(/Unlisted|Hidden/);
  });

  it('아티스트 없이 곡 이름만으로도 검색한다(D-068), 곡 이름도 없으면 거부', async () => {
    const { token, uid } = await googleSignIn('s5@example.com');
    const r = await search('', 'Hidden Track', token);
    expect((r.result as { status: string }).status).toBe('results');
    expect(await usage(uid, 'searches')).toBe(1);
    expect((await search('Unlisted Singer', ' ', token)).error?.status).toBe('INVALID_ARGUMENT');
  });

  it('기준 곡 몫이 0이면 주소를 붙여 넣으라는 결과(사용자 한도도 쓰지 않음), 후보 몫은 그대로', async () => {
    await db.doc('config/runtime').set({ limits: { service: { ytSearchSeed: 0 } } });
    const { token, uid } = await googleSignIn('s3@example.com');
    expect((await search('Unlisted Singer', 'Hidden Track', token)).result).toEqual({
      status: 'paste_link',
    });
    expect(await usage(uid, 'searches')).toBe(0);
    await db
      .doc('config/runtime')
      .set({ limits: { service: { ytSearchSeed: 50 }, user: { searches: 0 } } });
    expect((await search('Unlisted Singer', 'Hidden Track', token)).result).toEqual({
      status: 'paste_link',
    });
  });

  it('만들기가 곡을 못 찾으면 해석한 이름을 함께 돌려주고, 10초 간격에서 빠진다(바로 검색해 고른 곡으로 만들 수 있게)', async () => {
    const { token, uid } = await googleSignIn('s4@example.com');
    const r = await callFunction(
      'playlists-create',
      { text: '10 songs like Hidden Track by Unlisted Singer', locale: 'en' },
      token,
    );
    expect(r.result).toEqual({
      ok: false,
      reason: 'seed_not_found',
      seed: { artist: 'Unlisted Singer', title: 'Hidden Track' },
    });
    expect((await db.doc(`users/${uid}`).get()).get('lastCreateAt')).toBeUndefined();
    const again = await callFunction(
      'playlists-create',
      { text: '10 songs like Doja by Central Cee', locale: 'en' },
      token,
    );
    expect((again.result as { ok: boolean }).ok).toBe(true);
    // 만든 요청은 간격 기록이 남는다
    expect((await db.doc(`users/${uid}`).get()).get('lastCreateAt')).toBeDefined();
  });
});
