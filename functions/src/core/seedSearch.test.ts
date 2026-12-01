import type { Firestore } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';
import type { VideoDetail } from '../adapters/youtube-read.js';
import { memoryEvents } from '../testing/music.js';
import { BudgetExceededError } from './budget.js';
import { seedSearch } from './seedSearch.js';

/** 이름으로 YouTube 검색해 기준 곡 고르기 (SPEC 4.4, T37) */
const NOW = new Date('2026-11-30T03:00:00Z');

const video = (id: string, over: Partial<VideoDetail> = {}): VideoDetail => ({
  videoId: id,
  title: `Unlisted Singer - Hidden Track ${id}`,
  channelId: 'UCfake00000000000000000',
  channelTitle: `Channel ${id}`,
  description: 'DESCRIPTION-DO-NOT-STORE',
  durationSec: 200,
  publishedAt: '2024-01-01T00:00:00Z',
  embeddable: true,
  madeForKids: false,
  privacyStatus: 'public',
  categoryId: '10',
  ...over,
});

/** 곡 목록(이름 키 → 문서)과 쓰기 기록만 있는 작은 가짜 저장소 */
function fakeDb(songs: { id: string; key: string; lowInfo?: boolean; mbid?: string | null }[]) {
  const writes = new Map<string, unknown>();
  const db = {
    collection: () => ({
      where: (_f: string, _op: string, key: string) => ({
        limit: () => ({
          get: async () => ({
            docs: songs
              .filter((s) => s.key === key)
              .map((s) => ({
                id: s.id,
                get: (f: string) =>
                  f === 'lowInfo' ? s.lowInfo : f === 'mbid' ? s.mbid : undefined,
              })),
          }),
        }),
      }),
    }),
    doc: (path: string) => ({ path }),
    batch: () => {
      const pending: [string, unknown][] = [];
      return {
        set: (ref: { path: string }, data: unknown) => void pending.push([ref.path, data]),
        commit: async () => {
          for (const [k, v] of pending) writes.set(k, v);
        },
      };
    },
  } as unknown as Firestore;
  return { db, writes };
}

function setup(
  songs: Parameters<typeof fakeDb>[0] = [],
  opts: { ids?: string[]; fail?: Error; videos?: Record<string, VideoDetail> } = {},
) {
  const { db, writes } = fakeDb(songs);
  const ev = memoryEvents();
  const calls: string[] = [];
  const ports = {
    db,
    events: ev.sink,
    now: () => NOW,
    search: async (q: string, uid: string, n: number) => {
      calls.push(`search:${q}:${uid}:${n}`);
      if (opts.fail) throw opts.fail;
      return opts.ids ?? [];
    },
    videos: async (ids: string[]) => {
      calls.push(`videos:${ids.join(',')}`);
      return ids.flatMap((id) => (opts.videos?.[id] ? [opts.videos[id]] : [video(id)]));
    },
  };
  return { ports, calls, writes, events: ev.events };
}

const NAMES = { artist: 'Unlisted Singer', title: 'Hidden Track' };

describe('seedSearch', () => {
  it('곡 목록에 같은 이름의 보통 곡이 있으면 그 곡(검색 0회)', async () => {
    const s = setup([{ id: 'mbid-1', key: 'unlisted singer|hidden track', mbid: 'mbid-1' }]);
    expect(await seedSearch(s.ports, 'u1', NAMES)).toEqual({ status: 'known', songId: 'mbid-1' });
    expect(s.calls).toEqual([]);
    expect(s.events).toContainEqual(
      expect.objectContaining({
        type: 'seed_unlisted',
        attrs: { path: 'search', result: 'known' },
      }),
    );
  });

  it('정보가 적은 곡만 있으면 검색한다. 결과는 검색 순서대로 상위 5개 중 틀 수 있는 것만, 각각 확인 기록(설명 없음)을 남긴다', async () => {
    const s = setup(
      [{ id: 'li-x', key: 'unlisted singer|hidden track', lowInfo: true, mbid: null }],
      {
        ids: [
          'vid00000005',
          'vid00000001',
          'vidNoEmbed1',
          'vid00000003',
          'vid00000004',
          'vid00000006',
        ],
        videos: { vidNoEmbed1: video('vidNoEmbed1', { embeddable: false }) },
      },
    );
    const r = await seedSearch(s.ports, 'u1', NAMES);
    expect(s.calls[0]).toBe('search:Unlisted Singer Hidden Track:u1:5');
    // 6번째는 묻지도 않는다
    expect(s.calls[1]).toBe('videos:vid00000005,vid00000001,vidNoEmbed1,vid00000003,vid00000004');
    expect(r).toEqual({
      status: 'results',
      items: ['vid00000005', 'vid00000001', 'vid00000003', 'vid00000004'].map((id) => ({
        videoId: id,
        ytTitle: `Unlisted Singer - Hidden Track ${id}`,
        channelTitle: `Channel ${id}`,
      })),
    });
    expect([...s.writes.keys()]).toEqual(
      ['vid00000005', 'vid00000001', 'vid00000003', 'vid00000004'].map((id) => `linkChecks/${id}`),
    );
    expect(JSON.stringify([...s.writes.values()])).not.toContain('DESCRIPTION');
    // 이벤트에 검색 문장·제목이 없다
    expect(JSON.stringify(s.events)).not.toMatch(/Unlisted|Hidden/);
  });

  it('아티스트 없이 곡 이름만 주면 곡 목록을 건너뛰고 곡 이름만으로 검색한다 (D-068)', async () => {
    const s = setup([{ id: 'mbid-1', key: '|hidden track', mbid: 'mbid-1' }], {
      ids: ['vid00000001'],
    });
    const r = await seedSearch(s.ports, 'u1', { artist: '  ', title: 'Hidden Track' });
    expect(s.calls[0]).toBe('search:Hidden Track:u1:5');
    expect(r).toMatchObject({ status: 'results', items: [{ videoId: 'vid00000001' }] });
  });

  it('기준 곡 몫이나 사용자 검색 한도를 다 쓰면 주소를 붙여 넣으라는 결과, 결과가 없으면 none, 다른 오류는 그대로', async () => {
    for (const err of [
      new BudgetExceededError('service', 'ytSearchSeed', 50, 50, NOW),
      new BudgetExceededError('user', 'searches', 3, 3, NOW),
    ]) {
      const s = setup([], { fail: err });
      expect(await seedSearch(s.ports, 'u1', NAMES)).toEqual({ status: 'paste_link' });
      expect(s.writes.size).toBe(0);
      expect(s.events).toContainEqual(
        expect.objectContaining({
          attrs: { path: 'search', result: 'quota' },
          outcome: 'rejected',
        }),
      );
    }
    const empty = setup([], { ids: [] });
    expect(await seedSearch(empty.ports, 'u1', NAMES)).toEqual({ status: 'none' });
    expect(empty.calls).toEqual(['search:Unlisted Singer Hidden Track:u1:5']);
    const broken = setup([], { fail: new Error('network') });
    await expect(seedSearch(broken.ports, 'u1', NAMES)).rejects.toThrow('network');
  });
});
