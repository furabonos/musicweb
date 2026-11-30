import { describe, expect, it } from 'vitest';
import { lastDays, seoulDay, STATS_DAYS, visitToCount } from './siteStats.js';

/** 관리자 통계 (SPEC 4.11a, T48, D-061) */
describe('seoulDay — 한국 시간으로 날짜를 끊는다', () => {
  it('UTC 14:59는 같은 날, 15:00은 다음 날', () => {
    expect(seoulDay(new Date('2026-11-30T14:59:59Z'))).toBe('2026-11-30');
    expect(seoulDay(new Date('2026-11-30T15:00:00Z'))).toBe('2026-12-01');
  });
  it('달·해 경계', () => {
    expect(seoulDay(new Date('2026-12-31T15:00:00Z'))).toBe('2027-01-01');
  });
});

describe('lastDays — 오늘까지 30일, 오래된 것부터', () => {
  it('30개이고 빠지거나 겹치는 날이 없다(달 경계 포함)', () => {
    const days = lastDays(new Date('2026-12-05T01:00:00Z'));
    expect(days).toHaveLength(STATS_DAYS);
    expect(days[0]).toBe('2026-11-06');
    expect(days.at(-1)).toBe('2026-12-05');
    expect(new Set(days).size).toBe(STATS_DAYS);
  });
  it('한국 자정 직후에도 오늘은 한국 날짜', () => {
    expect(lastDays(new Date('2026-11-30T15:00:01Z')).at(-1)).toBe('2026-12-01');
  });
});

describe('visitToCount — 방문을 셀지', () => {
  it('같은 날이면 세지 않는다', () => {
    expect(visitToCount('2026-11-30', '2026-11-30')).toEqual({ day: false, month: false });
  });
  it('같은 달 다른 날이면 날만 센다', () => {
    expect(visitToCount('2026-11-29', '2026-11-30')).toEqual({ day: true, month: false });
  });
  it('다른 달이면 날과 달 둘 다', () => {
    expect(visitToCount('2026-11-30', '2026-12-01')).toEqual({ day: true, month: true });
    expect(visitToCount('2025-12-01', '2026-12-01')).toEqual({ day: true, month: true });
  });
  it('처음이거나 날짜 모양이 아니면 날과 달 둘 다', () => {
    expect(visitToCount(null, '2026-11-30')).toEqual({ day: true, month: true });
    expect(visitToCount('2026-11', '2026-11-30')).toEqual({ day: true, month: true });
    expect(visitToCount('garbage', '2026-11-30')).toEqual({ day: true, month: true });
  });
});
