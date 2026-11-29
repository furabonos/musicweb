import { describe, expect, it } from 'vitest';
import { MAX_STARTER_ARTISTS } from '../core/adminOps.js';
import starter from './starter-artists.json' with { type: 'json' };

/**
 * 처음 아티스트 목록 파일 형식 (T45, SPEC 4.4a, D-058).
 * 파일은 tools/build-starter-artists.ts가 만든다. 손으로 고쳤다면 이 검사를 통과해야 한다.
 */
const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('처음 아티스트 목록 파일', () => {
  const artists = starter.artists as { name: string; mbid: string; group: string }[];

  it('항목은 이름·MusicBrainz ID·구분(ko/global)만 가진다', () => {
    for (const a of artists) {
      expect(Object.keys(a).sort(), JSON.stringify(a)).toEqual(['group', 'mbid', 'name']);
      expect(a.mbid, `${a.name}: MusicBrainz 아티스트 ID 형식이 아님`).toMatch(MBID);
      expect(['ko', 'global'], `${a.name}: 구분은 ko 또는 global`).toContain(a.group);
      expect(a.name.trim(), `${a.mbid}: 이름이 비어 있음`).not.toBe('');
      expect(a.name.length).toBeLessThanOrEqual(200);
    }
  });

  it('같은 아티스트가 두 번 들어 있지 않다', () => {
    const ids = artists.map((a) => a.mbid);
    const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
    expect(dup, '중복 ID — 도구를 다시 돌리거나 한 줄을 지우세요').toEqual([]);
  });

  // SPEC 4.4a는 한국·해외 각 100명이 목표다. 해외는 순위에서 채널이 확인된 아티스트로 정확히 100명을 채운다.
  // 한국은 입력 이름 중 공식 채널 정보가 없는 아티스트가 빠지므로(2026-11-29 실행: 106명 중 87명) 범위로 본다.
  // 목록을 손으로 크게 줄이거나 늘렸다면 이 범위와 SPEC을 같이 고친다.
  it('한국·해외가 각각 목표(100명) 근처로 들어 있다', () => {
    const count = (g: string) => artists.filter((a) => a.group === g).length;
    expect(count('ko')).toBeGreaterThanOrEqual(70);
    expect(count('ko')).toBeLessThanOrEqual(120);
    expect(count('global')).toBe(100);
  });

  it(`관리자 "처음 목록 넣기"가 한 번에 넣을 수 있는 수(${MAX_STARTER_ARTISTS}명) 안이다 (T46)`, () => {
    // 한 트랜잭션 쓰기 500개 한도. 넘기려면 넣기를 여러 번으로 나누도록 adminOps.addStarterArtists를 고친다
    expect(artists.length).toBeLessThanOrEqual(MAX_STARTER_ARTISTS);
  });

  it('YouTube 데이터(채널·영상 ID, YouTube 주소)가 없다 — 공개 저장소, 30일 규칙(D-057)', () => {
    const text = JSON.stringify(starter);
    expect(text, 'YouTube 채널 ID를 넣지 마세요. 채널은 수집 작업이 찾습니다').not.toMatch(
      /UC[A-Za-z0-9_-]{22}/,
    );
    expect(text, 'YouTube 주소를 넣지 마세요').not.toMatch(/youtube\.com|youtu\.be/);
  });
});
