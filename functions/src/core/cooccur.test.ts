import { describe, expect, it } from 'vitest';
import {
  COOCCUR_MIN_PLAYLISTS,
  cooccurCandidates,
  pairIncrements,
  SWAP_BONUS,
  WEIGHT_CAP,
} from './cooccur.js';

/** 같이 담긴 곡 (SPEC 4.3a, T40, D-041) */
describe('pairIncrements — 곡 쌍 계산', () => {
  it('기준 곡과 담긴 곡의 모든 쌍을 양쪽으로 1씩, 자기 자신·중복은 없다', () => {
    const m = pairIncrements({
      seedSongId: 's',
      items: [{ songId: 'a' }, { songId: 'b' }, { songId: 'a' }],
    });
    expect([...m.keys()].sort()).toEqual(['a', 'b', 's']);
    expect([...(m.get('s')?.keys() ?? [])].sort()).toEqual(['a', 'b']);
    expect(m.get('a')?.get('b')).toEqual({ count: 1, swapCount: 0 });
    expect(m.get('a')?.has('a')).toBe(false);
  });

  it('"바꾸기"로 넣은 곡과 기준 곡의 쌍만 swapCount', () => {
    const m = pairIncrements({
      seedSongId: 's',
      items: [{ songId: 'a', swapped: true }, { songId: 'b' }],
    });
    expect(m.get('s')?.get('a')).toEqual({ count: 1, swapCount: 1 });
    expect(m.get('a')?.get('s')).toEqual({ count: 1, swapCount: 1 });
    expect(m.get('a')?.get('b')).toEqual({ count: 1, swapCount: 0 });
    expect(m.get('s')?.get('b')).toEqual({ count: 1, swapCount: 0 });
  });
});

describe('cooccurCandidates — 후보', () => {
  it('2개 재생목록 쌍은 후보에 없고 3개부터 있다', () => {
    expect(COOCCUR_MIN_PLAYLISTS).toBe(3);
    const c = cooccurCandidates({ two: { count: 2 }, three: { count: 3 } });
    expect(c.map((x) => x.songId)).toEqual(['three']);
  });

  it('바꾸기 가중치를 더하되 상한을 넘지 않고, 큰 순서', () => {
    const c = cooccurCandidates({
      plain: { count: 4 },
      swapped: { count: 3, swapCount: 1 },
      huge: { count: 500, swapCount: 100 },
    });
    expect(c).toEqual([
      { songId: 'huge', weight: WEIGHT_CAP },
      { songId: 'swapped', weight: 3 + SWAP_BONUS },
      { songId: 'plain', weight: 4 },
    ]);
  });

  it('이상한 값은 0으로 보고 건너뛴다, 개수 제한', () => {
    expect(cooccurCandidates({ x: { count: 'many' }, y: null, z: { count: 3 } })).toEqual([
      { songId: 'z', weight: 3 },
    ]);
    const many = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`s${i}`, { count: 3 }]));
    expect(cooccurCandidates(many, 30)).toHaveLength(30);
    expect(cooccurCandidates(undefined)).toEqual([]);
  });
});
