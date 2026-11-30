import { afterEach, describe, expect, it, vi } from 'vitest';
import { countVisit, VISIT_STORAGE_KEY } from './visit';

/** 방문 세기 (T48, D-061) */
afterEach(() => localStorage.clear());

describe('countVisit', () => {
  it('동시에 두 번 불려도(React 개발 모드 effect 두 번) 서버는 한 번만 부른다', async () => {
    const visit = vi.fn(async () => ({ day: '2026-11-30', counted: true }));
    const now = new Date('2026-11-30T03:00:00Z');
    await Promise.all([countVisit({ visit }, now), countVisit({ visit }, now)]);
    expect(visit).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(VISIT_STORAGE_KEY)).toBe('2026-11-30');
    await countVisit({ visit }, now);
    expect(visit).toHaveBeenCalledTimes(1);
  });

  it('한국 시간으로 날이 바뀌면 다시 센다(UTC로는 같은 날)', async () => {
    localStorage.setItem(VISIT_STORAGE_KEY, '2026-11-30');
    const visit = vi.fn(async () => ({ day: '2026-12-01', counted: true }));
    await countVisit({ visit }, new Date('2026-11-30T15:00:00Z'));
    expect(visit).toHaveBeenCalledWith('2026-11-30');
  });
});
