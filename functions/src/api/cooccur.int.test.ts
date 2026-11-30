import { beforeEach, describe, expect, it } from 'vitest';
import { seedDemoCatalog } from '../testing/demoCatalog.js';
import {
  allowNextCreate,
  callFunction,
  clearAuth,
  clearFirestore,
  emulatorDb,
  googleSignIn,
} from '../testing/emulator.js';

/** 같이 담긴 곡 집계 (SPEC 4.3a, T40, D-041). 에뮬레이터의 실제 callable을 부른다 */
const db = emulatorDb();
const REQUEST = '5 songs like Doja by Central Cee';

beforeEach(async () => {
  await clearFirestore();
  await clearAuth();
  await seedDemoCatalog(db);
});

async function makeAndSave(token: string) {
  await allowNextCreate(db);
  const r = await callFunction('playlists-create', { text: REQUEST, locale: 'en' }, token);
  expect(r.error).toBeUndefined();
  const id = (r.result as { id: string }).id;
  // 첫 곡을 바꾸기 → 바꾼 곡과 기준 곡의 쌍은 swapCount
  const swapped = await callFunction(
    'playlists-update',
    { id, action: 'replace', position: 0 },
    token,
  );
  expect(swapped.error).toBeUndefined();
  expect((await callFunction('playlists-save', { id }, token)).error).toBeUndefined();
  return id;
}

describe('저장할 때 같이 담긴 곡 횟수', () => {
  it('같은 재생목록을 두 번 저장해도 한 번만 세고, 바꾼 곡과 기준 곡 쌍은 swapCount', async () => {
    const { token } = await googleSignIn('a@example.com');
    const id = await makeAndSave(token);
    expect((await callFunction('playlists-save', { id }, token)).error).toBeUndefined();

    const pl = (await db.doc(`playlists/${id}`).get()).data() ?? {};
    const seed = String(pl.seed.songId);
    const items = pl.items as { songId: string; swapped?: boolean }[];
    expect(pl.cooccurCounted).toBe(true);
    const swappedId = items.find((i) => i.swapped)?.songId as string;
    expect(swappedId).toBeTruthy();
    const plain = items.find((i) => !i.swapped)?.songId as string;

    const seedPairs = (await db.doc(`cooccur/${seed}`).get()).get('pairs');
    expect(seedPairs[swappedId]).toEqual({ count: 1, swapCount: 1 });
    expect(seedPairs[plain]).toEqual({ count: 1 });
    // 양쪽으로 센다
    expect((await db.doc(`cooccur/${plain}`).get()).get(`pairs.${seed}.count`)).toBe(1);
  });

  it('집계 문서에 uid·이메일·재생목록 ID가 없고, 계정을 지워도 횟수는 남는다', async () => {
    const { token, uid } = await googleSignIn('b@example.com');
    const id = await makeAndSave(token);
    const before = (await db.collection('cooccur').get()).docs.map((d) => [d.id, d.data()]);
    expect(before.length).toBeGreaterThan(1);
    const text = JSON.stringify(before);
    expect(text).not.toContain(uid);
    expect(text).not.toContain(id);
    expect(text).not.toContain('b@example.com');

    expect((await callFunction('account-deleteAccount', {}, token)).error).toBeUndefined();
    expect((await db.doc(`playlists/${id}`).get()).exists).toBe(false);
    const after = (await db.collection('cooccur').get()).docs.map((d) => d.get('pairs'));
    expect(after).toEqual(before.map(([, d]) => (d as { pairs: unknown }).pairs));
  });

  it('클라이언트는 집계를 읽지 못한다(보안 규칙은 tests/rules), 저장 안 한 재생목록은 세지 않는다', async () => {
    const { token } = await googleSignIn('c@example.com');
    await allowNextCreate(db);
    const r = await callFunction('playlists-create', { text: REQUEST, locale: 'en' }, token);
    expect(r.error).toBeUndefined();
    expect((await db.collection('cooccur').get()).size).toBe(0);
  });
});
