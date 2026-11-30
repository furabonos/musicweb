import { FieldValue, type DocumentReference, type Firestore } from 'firebase-admin/firestore';
import { seoulDay } from '@musicweb/shared';

export { seoulDay };

/**
 * 관리자 통계 (SPEC 4.11a, T48, D-061).
 * - siteStats/{yyyy-mm-dd}, siteStats/{yyyy-mm}에 날짜·달 합계(visitors, playlists, signups)만 둔다. 누가인지 없음.
 * - 날짜는 한국 시간으로 끊는다(관리자가 한국에 있음). 사용량·한도의 태평양 시간과 다르다.
 * - 서버 전용 컬렉션이다(보안 규칙 match 없음). 관리자 화면은 admin-overview로 받는다.
 */
export const STAT_FIELDS = ['visitors', 'playlists', 'signups'] as const;
export type StatField = (typeof STAT_FIELDS)[number];
export type StatCounts = Record<StatField, number>;

export const STATS_DAYS = 30;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * 방문을 셀지 정한다. last는 브라우저가 마지막으로 센 날짜(서버가 돌려준 값)다.
 * - 같은 날이면 세지 않는다.
 * - 다른 날이면 그날을 센다. 처음이거나 값이 날짜 모양이 아니면 그달도 센다(그 브라우저가 이번 달에 센 적이 있는지 모름).
 * - 날짜 모양이면 달이 다를 때만 그달을 센다.
 */
export function visitToCount(last: string | null, today: string): { day: boolean; month: boolean } {
  if (last === today) return { day: false, month: false };
  if (last === null || !DAY_RE.test(last)) return { day: true, month: true };
  return { day: true, month: last.slice(0, 7) !== today.slice(0, 7) };
}

const dayRef = (db: Firestore, day: string) => db.doc(`siteStats/${day}`);
const monthRef = (db: Firestore, day: string) => db.doc(`siteStats/${day.slice(0, 7)}`);

/** 그날·그달 문서에 field +1 할 쓰기 목록(묶음·트랜잭션에 넣는다) */
export function statIncrements(
  db: Firestore,
  field: StatField,
  now: Date,
  which: { day: boolean; month: boolean } = { day: true, month: true },
): { ref: DocumentReference; data: Record<string, FieldValue> }[] {
  const day = seoulDay(now);
  const data = { [field]: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp() };
  return [
    ...(which.day ? [{ ref: dayRef(db, day), data }] : []),
    ...(which.month ? [{ ref: monthRef(db, day), data }] : []),
  ];
}

/** 방문 한 번 (site-visit). 센 날짜를 돌려주면 브라우저가 저장해 다음에 보낸다 */
export async function recordVisit(db: Firestore, last: string | null, now = new Date()) {
  const today = seoulDay(now);
  const which = visitToCount(last, today);
  const writes = statIncrements(db, 'visitors', now, which);
  if (writes.length > 0) {
    const batch = db.batch();
    for (const w of writes) batch.set(w.ref, w.data, { merge: true });
    await batch.commit();
  }
  return { day: today, counted: which.day };
}

/** today부터 거꾸로 n일의 한국 날짜(오래된 것부터) */
export function lastDays(now: Date, n = STATS_DAYS): string[] {
  const out: string[] = [];
  // 정오 기준으로 하루씩 빼면 날짜가 겹치거나 빠지지 않는다(한국은 서머타임 없음)
  const noon = new Date(`${seoulDay(now)}T12:00:00+09:00`).getTime();
  for (let i = n - 1; i >= 0; i--) out.push(seoulDay(new Date(noon - i * 86_400_000)));
  return out;
}

const counts = (data: Record<string, unknown> | undefined): StatCounts =>
  Object.fromEntries(
    STAT_FIELDS.map((f) => {
      const v = data?.[f];
      return [f, typeof v === 'number' && Number.isFinite(v) ? v : 0];
    }),
  ) as StatCounts;

export interface SiteStats {
  today: StatCounts & { day: string };
  month: StatCounts & { month: string };
  days: (StatCounts & { day: string })[];
}

/** 관리자 화면용: 오늘·이번 달·지난 30일 (문서 31개 읽기) */
export async function readSiteStats(db: Firestore, now = new Date()): Promise<SiteStats> {
  const days = lastDays(now);
  const today = days[days.length - 1] ?? seoulDay(now);
  const snaps = await db.getAll(...days.map((d) => dayRef(db, d)), monthRef(db, today));
  const daily = days.map((day, i) => ({ day, ...counts(snaps[i]?.data()) }));
  return {
    today: daily[daily.length - 1] ?? { day: today, ...counts(undefined) },
    month: { month: today.slice(0, 7), ...counts(snaps[days.length]?.data()) },
    days: daily,
  };
}
