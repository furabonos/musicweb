import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { beforeEach, describe, expect, it } from 'vitest';
import { firestoreLastfmCache } from '../adapters/lastfm.js';
import { TERMS_VERSION } from '@musicweb/shared';
import { deleteAuthUser } from '../core/account.js';
import { runPurge } from '../jobs/purge.js';
import { seedDemoCatalog } from '../testing/demoCatalog.js';
import {
  allowNextCreate,
  callFunction,
  clearAuth,
  clearFirestore,
  emulatorDb,
  googleSignIn,
  projectId,
} from '../testing/emulator.js';
import { memoryEvents } from '../testing/music.js';

/** 내 정보·계정 삭제 (SPEC 4.7, T24). 에뮬레이터의 실제 callable을 부른다 */
const db = emulatorDb();
if (!getApps().length) initializeApp({ projectId });
const REQUEST = '10 songs like Doja by Central Cee';
const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date());

beforeEach(async () => {
  await clearFirestore();
  await clearAuth();
  await seedDemoCatalog(db);
});

async function makePlaylist(token: string): Promise<string> {
  await allowNextCreate(db);
  const r = await callFunction('playlists-create', { text: REQUEST, locale: 'en' }, token);
  expect(r.error).toBeUndefined();
  return (r.result as { id: string }).id;
}

/** 한 사용자의 남은 데이터 수 (완료 기준: 계정 삭제 뒤 0건) */
async function leftovers(uid: string) {
  const playlists = await db.collection('playlists').where('ownerUid', '==', uid).get();
  // 재생목록이 지워졌는데 비공개 문서만 남은 경우(부모 없는 하위 문서)
  const privates = (await db.collectionGroup('private').get()).docs.filter((d) =>
    d.ref.path.startsWith('playlists/'),
  );
  let orphanPrivates = 0;
  for (const d of privates) {
    const parent = d.ref.parent.parent;
    if (parent && !(await parent.get()).exists) orphanPrivates++;
  }
  return {
    playlists: playlists.size,
    orphanPrivates,
    user: (await db.doc(`users/${uid}`).get()).exists ? 1 : 0,
    usage: (await db.collection(`users/${uid}/usage`).get()).size,
    oauth: (await db.doc(`secrets_oauth/${uid}`).get()).exists ? 1 : 0,
    ytExports: (await db.collection('ytExports').where('ownerUid', '==', uid).get()).size,
    reservations: (await db.collectionGroup('reservations').where('uid', '==', uid).get()).size,
  };
}
const NONE = {
  playlists: 0,
  orphanPrivates: 0,
  user: 0,
  usage: 0,
  oauth: 0,
  ytExports: 0,
  reservations: 0,
};

/** 테스트용: 만들기로 생기지 않는 사용자 데이터(YouTube 연결·내보낸 기록·정산 안 된 예약) */
async function seedExtras(uid: string) {
  await db.doc(`secrets_oauth/${uid}`).set({ enc: 'x' });
  await db.collection('ytExports').add({ ownerUid: uid, youtubePlaylistId: 'PLx', itemCount: 1 });
  await db
    .collection(`usage/${today()}/reservations`)
    .add({ uid, service: { ytUnits: 50 }, settled: false });
}

describe('account-me (T24)', () => {
  it('내 재생목록·오늘 만들기 사용량·한도·초기화 시각, 검색 문장은 없음', async () => {
    const { token } = await googleSignIn('me@example.com');
    const id = await makePlaylist(token);
    const other = await googleSignIn('other@example.com');
    await makePlaylist(other.token);

    const r = await callFunction('account-me', {}, token);
    expect(r.error).toBeUndefined();
    const me = r.result as {
      playlists: { id: string; state: string; songs: number; title: string }[];
      usage: { playlists: { used: number; limit: number } };
      resetAt: string;
    };
    expect(me.playlists).toEqual([
      expect.objectContaining({ id, state: 'draft', songs: 10, title: expect.any(String) }),
    ]);
    expect(me.usage.playlists).toEqual({ used: 1, limit: 10 });
    expect(Date.parse(me.resetAt)).toBeGreaterThan(Date.now());
    expect(JSON.stringify(me)).not.toContain(REQUEST);
  });

  it('로그인하지 않으면 unauthenticated', async () => {
    expect((await callFunction('account-me', {})).error?.status).toBe('UNAUTHENTICATED');
    expect((await callFunction('account-deleteAccount', {})).error?.status).toBe('UNAUTHENTICATED');
    expect((await callFunction('account-consent', { version: TERMS_VERSION })).error?.status).toBe(
      'UNAUTHENTICATED',
    );
  });
});

describe('약관 동의 account-consent (T25, SPEC 4.12, D-060)', () => {
  const usageDocs = async (uid: string) => (await db.collection(`users/${uid}/usage`).get()).size;
  const owned = async (uid: string) =>
    (await db.collection('playlists').where('ownerUid', '==', uid).get()).size;

  it('동의 전에는 만들기 거부(한도도 안 씀) → 지금 판에 동의하면 만들 수 있다', async () => {
    const me = await googleSignIn('new@example.com', { agree: false });
    const before = await callFunction('account-me', {}, me.token);
    expect((before.result as { consented: boolean }).consented).toBe(false);

    const r = await callFunction('playlists-create', { text: REQUEST, locale: 'en' }, me.token);
    expect(r.error?.status).toBe('FAILED_PRECONDITION');
    expect(r.error?.details).toEqual({ reason: 'consentRequired' });
    expect(await owned(me.uid)).toBe(0);
    expect(await usageDocs(me.uid)).toBe(0);

    const ok = await callFunction('account-consent', { version: TERMS_VERSION }, me.token);
    expect(ok.error).toBeUndefined();
    const user = (await db.doc(`users/${me.uid}`).get()).data();
    expect(user?.consentVersion).toBe(TERMS_VERSION);
    expect(user?.consentAt).toBeDefined();
    const after = await callFunction('account-me', {}, me.token);
    expect((after.result as { consented: boolean }).consented).toBe(true);
    await makePlaylist(me.token);
    expect(await owned(me.uid)).toBe(1);
  });

  it('예전 판에 동의한 사용자는 다시 동의해야 하고, 예전 판으로는 동의할 수 없다', async () => {
    const me = await googleSignIn('old@example.com', { agree: false });
    await db.doc(`users/${me.uid}`).set({ consentVersion: '2000-01-01' });
    const r = await callFunction('playlists-create', { text: REQUEST, locale: 'en' }, me.token);
    expect(r.error?.details).toEqual({ reason: 'consentRequired' });

    const stale = await callFunction('account-consent', { version: '2000-01-01' }, me.token);
    expect(stale.error?.status).toBe('FAILED_PRECONDITION');
    expect(stale.error?.details).toEqual({ reason: 'termsChanged' });
    expect((await db.doc(`users/${me.uid}`).get()).get('consentVersion')).toBe('2000-01-01');
    expect((await callFunction('account-consent', { nope: 1 }, me.token)).error?.status).toBe(
      'INVALID_ARGUMENT',
    );
    // 판 길이 경계: 32자까지 받고(지금 판이 아니라 termsChanged), 33자는 입력 오류
    const v32 = await callFunction('account-consent', { version: 'x'.repeat(32) }, me.token);
    expect(v32.error?.details).toEqual({ reason: 'termsChanged' });
    const v33 = await callFunction('account-consent', { version: 'x'.repeat(33) }, me.token);
    expect(v33.error?.status).toBe('INVALID_ARGUMENT');
  });

  it('차단 계정은 동의를 기록할 수 없고, 동의 전 차단 계정의 만들기는 차단이 먼저 나온다', async () => {
    const me = await googleSignIn('blocked@example.com', { agree: false });
    await db.doc(`users/${me.uid}`).set({ blocked: true });
    const c = await callFunction('account-consent', { version: TERMS_VERSION }, me.token);
    expect(c.error?.details).toEqual({ reason: 'blocked' });
    expect((await db.doc(`users/${me.uid}`).get()).get('consentVersion')).toBeUndefined();
    const r = await callFunction('playlists-create', { text: REQUEST, locale: 'en' }, me.token);
    expect(r.error?.details).toEqual({ reason: 'blocked' });
  });

  it('지운 계정의 남은 토큰으로는 동의를 기록하지 않는다(사용자 문서가 다시 생기지 않음)', async () => {
    const me = await googleSignIn('gone@example.com');
    expect((await callFunction('account-deleteAccount', {}, me.token)).error).toBeUndefined();
    const r = await callFunction('account-consent', { version: TERMS_VERSION }, me.token);
    expect(r.error?.details).toEqual({ reason: 'accountDeleted' });
    expect((await db.doc(`users/${me.uid}`).get()).exists).toBe(false);
  });
});

describe('account-deleteAccount (T24, SPEC 4.7)', () => {
  it('계정 삭제 후 그 사용자의 재생목록·비공개 문서·사용량·secrets_oauth·내보낸 기록·정산 안 된 예약의 uid가 0건', async () => {
    const me = await googleSignIn('leaving@example.com');
    const stay = await googleSignIn('staying@example.com');
    await makePlaylist(me.token);
    const saved = await makePlaylist(me.token);
    expect((await callFunction('playlists-save', { id: saved }, me.token)).error).toBeUndefined();
    await makePlaylist(stay.token);
    await seedExtras(me.uid);
    await seedExtras(stay.uid);
    expect((await leftovers(me.uid)).playlists).toBe(2);

    const r = await callFunction('account-deleteAccount', {}, me.token);
    expect(r.error).toBeUndefined();
    expect(await leftovers(me.uid)).toEqual(NONE);
    // 로그인 계정도 지워지고, 삭제 표시는 끝난 시각과 함께 잠시 남는다(남은 토큰으로 다시 쓰지 못하게, D-059)
    await expect(getAuth().getUser(me.uid)).rejects.toMatchObject({ code: 'auth/user-not-found' });
    expect((await db.doc(`accountDeletions/${me.uid}`).get()).get('doneAt')).toBeDefined();
    // 예약 기록 자체(서비스 사용량)는 uid만 빠지고 남는다
    const seeded = await db
      .collection(`usage/${today()}/reservations`)
      .where('service.ytUnits', '==', 50)
      .get();
    expect(seeded.size).toBe(2);
    expect(seeded.docs.filter((d) => d.get('uid') === undefined)).toHaveLength(1);

    // 다른 사용자는 그대로
    const s = await leftovers(stay.uid);
    expect(s).toMatchObject({ playlists: 1, user: 1, usage: 1, oauth: 1, ytExports: 1 });
    expect(s.reservations).toBe(1);
  });

  it('지운 뒤 아직 유효한 토큰으로 만들기를 불러도 거부되고 데이터가 다시 생기지 않는다', async () => {
    const me = await googleSignIn('ghost@example.com');
    await makePlaylist(me.token);
    expect((await callFunction('account-deleteAccount', {}, me.token)).error).toBeUndefined();

    await allowNextCreate(db);
    const again = await callFunction('playlists-create', { text: REQUEST, locale: 'en' }, me.token);
    expect(again.error?.status).toBe('UNAUTHENTICATED');
    expect(again.error?.details).toEqual({ reason: 'accountDeleted' });
    expect(await leftovers(me.uid)).toEqual(NONE);
  });

  it('중간에 끝나지 못한 삭제는 표시가 남고 밤 정리가 마저 지운다(7일 안)', async () => {
    const me = await googleSignIn('half@example.com');
    await makePlaylist(me.token);
    await seedExtras(me.uid);
    // 표시만 남고 지우기 전에 멈춘 상태
    await db.doc(`accountDeletions/${me.uid}`).set({ requestedAt: new Date() });

    const summary = await runPurge({
      db,
      events: memoryEvents().sink,
      lastfmCache: firestoreLastfmCache(db),
      deleteAuthUser: (uid) => deleteAuthUser(getAuth(), uid),
    });
    expect(summary.accounts).toBe(1);
    expect(await leftovers(me.uid)).toEqual(NONE);
    await expect(getAuth().getUser(me.uid)).rejects.toMatchObject({ code: 'auth/user-not-found' });
    // 이번에 끝났으므로 표시는 끝난 시각과 함께 남는다
    expect((await db.doc(`accountDeletions/${me.uid}`).get()).get('doneAt')).toBeDefined();

    // 그 사이 남은 토큰으로 다시 쓴 데이터가 있어도 다음 밤에 지우고, 2시간이 지난 표시는 없앤다
    await db.doc(`users/${me.uid}/usage/${today()}`).set({ playlists: 1 });
    const later = new Date(Date.now() + 3 * 60 * 60 * 1000);
    await runPurge({
      db,
      events: memoryEvents().sink,
      lastfmCache: firestoreLastfmCache(db),
      deleteAuthUser: (uid) => deleteAuthUser(getAuth(), uid),
      now: () => later,
    });
    expect(await leftovers(me.uid)).toEqual(NONE);
    expect((await db.collection('accountDeletions').get()).size).toBe(0);
  });

  it('밤 정리: 한 계정 삭제가 실패해도 다음 계정은 지운다', async () => {
    const bad = await googleSignIn('bad@example.com');
    const good = await googleSignIn('good@example.com');
    await makePlaylist(good.token);
    for (const u of [bad.uid, good.uid]) {
      await db.doc(`accountDeletions/${u}`).set({ requestedAt: new Date() });
    }
    const run = runPurge({
      db,
      events: memoryEvents().sink,
      lastfmCache: firestoreLastfmCache(db),
      deleteAuthUser: async (uid) => {
        if (uid === bad.uid) throw new Error('auth down');
        await deleteAuthUser(getAuth(), uid);
      },
    });
    // 실패한 단계가 있으면 정리 작업은 끝에 오류를 던진다(재시도·알림용)
    await expect(run).rejects.toThrow('auth down');
    expect(await leftovers(good.uid)).toEqual(NONE);
    await expect(getAuth().getUser(good.uid)).rejects.toMatchObject({
      code: 'auth/user-not-found',
    });
    // 실패한 계정은 표시가 그대로 남아 다음 밤에 다시 한다
    const badMark = await db.doc(`accountDeletions/${bad.uid}`).get();
    expect(badMark.exists).toBe(true);
    expect(badMark.get('doneAt')).toBeUndefined();
  });
});
