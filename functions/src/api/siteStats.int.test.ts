import { beforeEach, describe, expect, it } from 'vitest';
import { TERMS_VERSION } from '@musicweb/shared';
import { seoulDay } from '../core/siteStats.js';
import { seedDemoCatalog } from '../testing/demoCatalog.js';
import {
  callFunction,
  clearAuth,
  clearFirestore,
  emulatorDb,
  googleSignIn,
} from '../testing/emulator.js';

/** 관리자 통계 (SPEC 4.11a, T48, D-061). 에뮬레이터의 실제 callable을 부른다 */
const db = emulatorDb();
const ADMIN = 'admin@example.com';

beforeEach(async () => {
  await clearFirestore();
  await clearAuth();
});

// 한국 자정 전후에 돌려도 흔들리지 않게 시험마다 한 번만 구한다
let today = '';
beforeEach(() => {
  today = seoulDay(new Date());
});
const day = () => today;
const month = () => today.slice(0, 7);
async function stat(id: string) {
  const d = (await db.doc(`siteStats/${id}`).get()).data() ?? {};
  return { visitors: d.visitors ?? 0, playlists: d.playlists ?? 0, signups: d.signups ?? 0 };
}

describe('site-visit — 방문 세기', () => {
  it('처음 → 날·달 +1, 같은 날 다시 → 그대로, 지난달에 센 브라우저 → 날·달 +1 (같은 달 다른 날은 단위 시험 visitToCount)', async () => {
    const first = await callFunction('site-visit', { last: null });
    expect(first.error).toBeUndefined();
    expect(first.result).toEqual({ day: day(), counted: true });

    const again = await callFunction('site-visit', { last: day() });
    expect(again.result).toEqual({ day: day(), counted: false });
    expect(await stat(day())).toMatchObject({ visitors: 1 });
    expect(await stat(month())).toMatchObject({ visitors: 1 });

    await callFunction('site-visit', { last: '2000-01-01' });
    expect(await stat(day())).toMatchObject({ visitors: 2 });
    expect(await stat(month())).toMatchObject({ visitors: 2 });
  });

  it('방문 기록에는 합계만 있다(로그인해도 uid·이메일 없음)', async () => {
    const { token, uid } = await googleSignIn('someone@example.com');
    await callFunction('site-visit', { last: null }, token);
    const docs = await db.collection('siteStats').get();
    expect(docs.size).toBe(2);
    const text = JSON.stringify(docs.docs.map((d) => d.data()));
    expect(text).not.toContain(uid);
    expect(text).not.toContain('someone');
  });

  it('잘못된 입력은 invalid-argument, 아무것도 세지 않는다', async () => {
    for (const data of [{}, { last: 5 }, { last: 'x'.repeat(11) }, { last: null, extra: 1 }]) {
      const r = await callFunction('site-visit', data);
      expect(r.error?.status).toBe('INVALID_ARGUMENT');
    }
    expect((await db.collection('siteStats').get()).size).toBe(0);
  });
});

describe('만든 재생목록·새 가입자', () => {
  it('만들기 성공 → playlists +1 (날·달)', async () => {
    await seedDemoCatalog(db);
    const { token } = await googleSignIn('maker@example.com');
    const r = await callFunction(
      'playlists-create',
      { text: '10 songs like Doja by Central Cee', locale: 'en' },
      token,
    );
    expect(r.error).toBeUndefined();
    expect(await stat(day())).toMatchObject({ playlists: 1 });
    expect(await stat(month())).toMatchObject({ playlists: 1 });
  });

  it('첫 동의만 signups +1, 판이 바뀌어 다시 동의하면 세지 않는다', async () => {
    const { token, uid } = await googleSignIn('new@example.com', { agree: false });
    expect((await callFunction('account-consent', { version: TERMS_VERSION }, token)).error).toBe(
      undefined,
    );
    expect(await stat(day())).toMatchObject({ signups: 1 });
    expect(await stat(month())).toMatchObject({ signups: 1 });
    // 예전 판에 동의했던 계정이 새 판에 동의
    await db.doc(`users/${uid}`).update({ consentVersion: '2000-01-01' });
    await callFunction('account-consent', { version: TERMS_VERSION }, token);
    await callFunction('account-consent', { version: TERMS_VERSION }, token);
    expect(await stat(day())).toMatchObject({ signups: 1 });
  });
});

describe('admin-overview의 stats', () => {
  it('관리자는 오늘·이번 달·지난 30일을 받고, 관리자가 아니면 거부', async () => {
    await callFunction('site-visit', { last: null });
    await db.doc('siteStats/2000-01-01').set({ visitors: 99 }); // 30일 밖은 안 나온다
    const admin = await googleSignIn(ADMIN);
    const r = await callFunction('admin-overview', {}, admin.token);
    expect(r.error).toBeUndefined();
    const stats = (
      r.result as {
        stats: {
          today: Record<string, unknown>;
          month: Record<string, unknown>;
          days: { day: string; visitors: number }[];
        };
      }
    ).stats;
    expect(stats.today).toEqual({ day: day(), visitors: 1, playlists: 0, signups: 0 });
    expect(stats.month).toEqual({ month: month(), visitors: 1, playlists: 0, signups: 0 });
    expect(stats.days).toHaveLength(30);
    expect(stats.days.at(-1)?.day).toBe(day());
    expect(stats.days.reduce((a, d) => a + d.visitors, 0)).toBe(1);

    const other = await googleSignIn('someone@example.com');
    expect((await callFunction('admin-overview', {}, other.token)).error?.status).toBe(
      'PERMISSION_DENIED',
    );
  });
});
