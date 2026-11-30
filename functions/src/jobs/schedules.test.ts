import { describe, expect, it } from 'vitest';
import { DEFAULT_LIMITS } from './ingest.js';
import * as schedules from './schedules.js';
import { INGEST_DEADLINE_MS, INGEST_TIMEOUT_SECONDS } from './schedules.js';

/** 예약 작업 설정 (T47, SPEC 4.4a·6.3, D-058) */
type Endpoint = {
  timeoutSeconds?: number;
  scheduleTrigger?: { schedule?: string; timeZone?: string };
};
const endpoint = (fn: unknown): Endpoint => (fn as { __endpoint?: Endpoint }).__endpoint ?? {};

/** 'every day HH:MM' → 자정부터 분 */
function startMinute(name: string): number {
  const s = endpoint((schedules as Record<string, unknown>)[name]).scheduleTrigger?.schedule ?? '';
  const m = /^every day (\d{2}):(\d{2})$/.exec(s);
  if (!m) throw new Error(`${name}: 예상하지 못한 예약 형식 ${s}`);
  return Number(m[1]) * 60 + Number(m[2]);
}
const timeoutMinutes = (name: string) =>
  (endpoint((schedules as Record<string, unknown>)[name]).timeoutSeconds ?? 60) / 60;

describe('밤 수집 실행 시간', () => {
  it('수집은 30분(예약 함수 최대 1,800초)까지 돌고, 마감은 그보다 1분 앞이다', () => {
    expect(INGEST_TIMEOUT_SECONDS).toBe(1800);
    expect(endpoint(schedules.ingestNightly).timeoutSeconds).toBe(INGEST_TIMEOUT_SECONDS);
    expect(INGEST_DEADLINE_MS).toBe((INGEST_TIMEOUT_SECONDS - 60) * 1000);
  });

  it('한 번에 도는 아티스트는 30명이다', () => {
    expect(DEFAULT_LIMITS.maxArtists).toBe(30);
  });
});

describe('예약 시각', () => {
  const all = Object.entries(schedules).filter(([, v]) => endpoint(v).scheduleTrigger);

  it('모든 예약 작업은 태평양 시간이고 예약 함수 최대 실행 시간(1,800초) 안이다', () => {
    expect(all.length).toBeGreaterThan(5);
    for (const [name, fn] of all) {
      expect(endpoint(fn).scheduleTrigger?.timeZone, name).toBe('America/Los_Angeles');
      expect(endpoint(fn).timeoutSeconds ?? 60, name).toBeLessThanOrEqual(1800);
    }
  });

  it('음악 데이터(MusicBrainz 초당 1회)를 쓰는 밤 작업은 시간이 겹치지 않는다', () => {
    // 초당 1회 줄은 함수 안에서만 지켜진다(D-024). 두 작업이 겹치면 합쳐서 초당 2회가 된다.
    // 예약 실행은 몇 초 늦게 시작할 수 있어, 앞 작업의 최대 실행 시간 끝과 다음 시작 사이에 1분 이상 둔다.
    // 음악 데이터를 쓰는 예약 작업을 새로 만들면 이 목록에 넣는다.
    const music = [
      'rematchNightly',
      'channelCollectNightly',
      'retryFailedSeedsNightly',
      'ingestNightly',
      'precomputeNightly',
      'prewarmResultsNightly',
    ];
    const windows = music
      .map((name) => ({
        name,
        start: startMinute(name),
        end: startMinute(name) + timeoutMinutes(name),
      }))
      .sort((a, b) => a.start - b.start);
    for (let i = 1; i < windows.length; i++) {
      const prev = windows[i - 1];
      const cur = windows[i];
      if (!prev || !cur) continue;
      expect(
        prev.end,
        `${prev.name}(최대 ${prev.end}분까지)와 ${cur.name}(${cur.start}분 시작) 사이에 1분 여유가 없다 — 뒤 작업 시작을 옮기세요`,
      ).toBeLessThanOrEqual(cur.start - 1);
    }
  });
});
