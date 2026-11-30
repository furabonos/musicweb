import { describe, expect, it } from 'vitest';
import type { Llm, StructuredRequest } from '../adapters/llm.js';
import type { VideoDetail } from '../adapters/youtube-read.js';
import { memoryEvents } from '../testing/music.js';
import { SourceUnavailableError } from '../adapters/music-http.js';
import { BudgetExceededError } from './budget.js';
import { songKey, type SongDoc } from './catalog.js';
import type { ParsedRequest } from './parseRequest.js';
import { toSparse, toVector } from '@musicweb/shared/similarity';
import { averageVector, recommend, type RecommendPorts } from './recommend.js';

const NOW = new Date('2026-11-22T00:00:00Z');
const RH = 'a74b1b7f-71a5-4011-9441-d0b5e4122711';
const RH_CHANNEL = 'UCq19-LqvG35A-30oyAiPiqA';
const mbid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const SEED = {
  mbid: mbid(1),
  artist: 'Radiohead',
  artistMbid: RH,
  title: 'Karma Police',
  releaseYear: 1997,
};
const NO_SURPRISES = {
  mbid: mbid(2),
  artist: 'Radiohead',
  artistMbid: RH,
  title: 'No Surprises',
  releaseYear: 1997,
};
const PARANOID = {
  mbid: mbid(3),
  artist: 'Radiohead',
  artistMbid: RH,
  title: 'Paranoid Android',
  releaseYear: 1997,
};
const LUCKY = {
  mbid: mbid(4),
  artist: 'Radiohead',
  artistMbid: RH,
  title: 'Lucky',
  releaseYear: 1997,
};
const AIRBAG = {
  mbid: mbid(5),
  artist: 'Radiohead',
  artistMbid: RH,
  title: 'Airbag',
  releaseYear: 1997,
};
const LET_DOWN = {
  mbid: mbid(6),
  artist: 'Radiohead',
  artistMbid: RH,
  title: 'Let Down',
  releaseYear: 1997,
};

const link = (videoId: string, kind = 'official_audio') => ({
  videoId,
  kind,
  status: 'active',
  embeddable: true,
  madeForKids: false,
  durationSec: 240,
  verifiedAt: new Date(NOW.getTime() - 86_400_000),
});

function video(id: string, title: string): VideoDetail {
  return {
    videoId: id,
    title,
    channelId: RH_CHANNEL,
    channelTitle: 'Radiohead',
    description: '',
    durationSec: 260,
    publishedAt: '2020-01-01T00:00:00Z',
    embeddable: true,
    madeForKids: false,
    privacyStatus: 'public',
  };
}

interface World {
  catalog: SongDoc[];
  links: Record<string, ReturnType<typeof link>[]>;
  lbSimilar: { mbid: string; title: string; artist: string }[];
  aiCandidates: { artist: string; title: string }[];
  /** AI 고르기 응답을 만드는 함수. 기본: 받은 후보를 순서대로 다 고름 */
  pick?: (req: StructuredRequest) => unknown;
  recordings?: Record<string, { youtubeVideoIds: string[] }>;
  videos?: Record<string, VideoDetail>;
  searchResults?: Record<string, string[]>;
  searchBudgetLeft?: number;
  /** 이미 어느 곡에든 연결된 영상(saveLink가 저장하지 않음) */
  alreadyLinked?: string[];
  /** 이 출처는 장애 */
  down?: ('listenbrainz' | 'ai_candidates')[];
  /** YouTube 단위 한도 초과 */
  ytUnitsExhausted?: boolean;
  mbSearch?: { mbid: string; title: string; artist: string; artistMbid: string | null }[];
}

function world(over: Partial<World> = {}): World {
  return {
    catalog: [SEED, NO_SURPRISES, PARANOID],
    links: {
      [SEED.mbid]: [link('seedVideo01')],
      [NO_SURPRISES.mbid]: [link('noSurp00001')],
      [PARANOID.mbid]: [link('paranoidLv1', 'live')],
    },
    lbSimilar: [NO_SURPRISES, PARANOID, LUCKY, AIRBAG],
    aiCandidates: [
      { artist: 'Nobody Real', title: 'A Song That Does Not Exist' },
      { artist: 'Radiohead', title: 'No Surprises' },
    ],
    ...over,
  };
}

function setup(w: World) {
  const calls: string[] = [];
  const saved: string[] = [];
  const ev = memoryEvents();
  const songs = new Map(w.catalog.map((s) => [s.mbid, s]));
  const llm: Llm = {
    structured: async (req) => {
      calls.push(req.op);
      if (req.op === 'llm.candidates') {
        if (w.down?.includes('ai_candidates')) throw new Error('llm down');
        return { songs: w.aiCandidates };
      }
      if (w.pick) return w.pick(req);
      const cands = (req.input as { candidates: { id: string }[] }).candidates;
      return { picks: cands.map((c) => ({ id: c.id, reason: `fits ${c.id}` })) };
    },
  };
  let searchLeft = w.searchBudgetLeft ?? Infinity;
  const ports: RecommendPorts = {
    songs: {
      byIds: async (ids) =>
        new Map(ids.flatMap((id) => (songs.has(id) ? [[id, songs.get(id) as SongDoc]] : []))),
      byKeys: async (keys) =>
        new Map(
          [...songs.values()].flatMap((s) => {
            const k = songKey(s.artist, s.title);
            return keys.includes(k) ? [[k, s]] : [];
          }),
        ),
      byArtists: async () => [],
    },
    links: async (ids) => {
      calls.push(`links:${ids.length}`);
      return new Map(ids.flatMap((id) => (w.links[id] ? [[id, w.links[id]]] : [])));
    },
    music: {
      lbSearch: async () => [
        { mbid: SEED.mbid, title: SEED.title, artist: SEED.artist, releaseName: null },
      ],
      mbSearch: async () =>
        (w.mbSearch ?? []).map((r) => ({
          ...r,
          firstReleaseYear: 1997,
          score: 100,
          disambiguation: null,
          lengthMs: null,
        })),
      similarRecordings: async () => {
        if (w.down?.includes('listenbrainz')) throw new SourceUnavailableError('listenbrainz', 503);
        return w.lbSimilar.map((s, i) => ({ ...s, releaseName: null, score: 100 - i }));
      },
      similarArtists: async () => [],
      getRecording: async (id) => {
        calls.push(`getRecording:${id}`);
        const s = [LUCKY, AIRBAG, LET_DOWN].find((x) => x.mbid === id);
        if (!s) return null;
        return {
          mbid: s.mbid,
          title: s.title,
          artist: s.artist,
          artistMbid: s.artistMbid,
          firstReleaseYear: s.releaseYear,
          youtubeVideoIds: w.recordings?.[id]?.youtubeVideoIds ?? [],
          workMbids: [],
          genres: [],
          tags: [],
        };
      },
      works: async () => new Map(),
    },
    yt: {
      videos: async (ids) => {
        calls.push(`videos:${ids.join(',')}`);
        if (w.ytUnitsExhausted)
          throw new BudgetExceededError('service', 'ytUnits', 9000, 9000, NOW);
        return ids.flatMap((id) => (w.videos?.[id] ? [w.videos[id]] : []));
      },
      search: async (q) => {
        calls.push(`search:${q}`);
        if (searchLeft <= 0) throw new BudgetExceededError('user', 'searches', 10, 10, NOW);
        searchLeft--;
        return w.searchResults?.[q] ?? [];
      },
    },
    officialChannels: async () => [RH_CHANNEL],
    saveLink: async (song, v) => {
      if (w.alreadyLinked?.includes(v.videoId)) return false;
      saved.push(`${song.mbid}:${v.videoId}`);
      return true;
    },
    llm,
    events: ev.sink,
    now: () => NOW,
  };
  return { ports, calls, saved, events: ev.events };
}

const req = (over: Partial<ParsedRequest> = {}): ParsedRequest => ({
  seed: { artist: 'Radiohead', title: 'Karma Police' },
  count: 10,
  include: { live: false, cover: false, remix: false },
  locale: 'en',
  unsupported: [],
  ...over,
});
const stepOf = (events: { type: string; attrs: Record<string, unknown> }[], step: string) =>
  events.find((e) => e.type === 'recommend_step' && e.attrs.step === step)?.attrs;

describe('recommend — AI가 지어낸 곡·목록 밖 선택', () => {
  it('AI가 지어낸 곡은 결과에 없고 catalog_filter의 hallucinated로 기록', async () => {
    const { ports, events } = setup(world());
    const r = await recommend(ports, req(), { uid: 'u1' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.items.map((i) => i.title)).not.toContain('A Song That Does Not Exist');
    expect(stepOf(events, 'catalog_filter')).toMatchObject({ hallucinated: 1 });
    // AI와 ListenBrainz가 함께 낸 곡(No Surprises)은 지어낸 것이 아님
    expect(r.items.map((i) => i.title)).toContain('No Surprises');
    // 기준 곡 자신은 후보에서 빠짐
    expect(r.items.map((i) => i.songId)).not.toContain(SEED.mbid);
  });

  it('AI가 목록 밖 id를 고르면 버리고 ai_pick에 기록, 중복 선택도 버림', async () => {
    const pick = (q: StructuredRequest) => {
      const ids = (q.input as { candidates: { id: string }[] }).candidates.map((c) => c.id);
      return {
        picks: [
          { id: 'c99', reason: 'not in the list' },
          { id: 'Radiohead - Creep', reason: 'made up' },
          { id: ids[0], reason: 'first' },
          { id: ids[0], reason: 'again' },
        ],
      };
    };
    const { ports, events } = setup(world({ pick }));
    const r = await recommend(ports, req({ count: 5 }), { uid: 'u1' });
    if (!r.ok) throw new Error('fail');
    expect(r.items.filter((i) => i.reason === 'first')).toHaveLength(1);
    expect(
      r.items.some(
        (i) => i.reason === 'not in the list' || i.reason === 'made up' || i.reason === 'again',
      ),
    ).toBe(false);
    expect(stepOf(events, 'ai_pick')).toMatchObject({ hallucinated: 2, filtered: 3 });
  });

  it('AI 고르기가 실패하면 AI 없는 방식으로 고르고 고정 이유 문장(ai_fallback: ai_error)', async () => {
    const { ports, events } = setup(
      world({
        pick: () => {
          throw new Error('llm down');
        },
      }),
    );
    const r = await recommend(ports, req(), { uid: 'u1' });
    if (!r.ok) throw new Error('fail');
    expect(r.items.length).toBeGreaterThan(0);
    expect(r.items.every((i) => i.reason === 'People who play Karma Police also play this.')).toBe(
      true,
    );
    expect(events.filter((e) => e.type === 'ai_fallback').map((e) => e.attrs)).toEqual([
      { reason: 'ai_error' },
    ]);
  });

  it('이유는 한 줄·140자로 자름', async () => {
    const pick = (q: StructuredRequest) => ({
      picks: [
        {
          id: (q.input as { candidates: { id: string }[] }).candidates[0]?.id,
          reason: `line1\nline2 ${'x'.repeat(300)}`,
        },
      ],
    });
    const { ports } = setup(world({ pick }));
    const r = await recommend(ports, req(), { uid: 'u1' });
    if (!r.ok) throw new Error('fail');
    const reason = r.items[0]?.reason ?? '';
    expect(reason).not.toContain('\n');
    expect([...reason].length).toBe(140);
  });
});

describe('recommend — 모자랄 때', () => {
  it('후보가 모자라면 모자란 대로 돌려주고 이유 코드를 붙임', async () => {
    const { ports } = setup(world());
    const r = await recommend(ports, req({ count: 10 }), { uid: 'u1' });
    if (!r.ok) throw new Error('fail');
    expect(r.items.length).toBeLessThan(10);
    expect(r.shortfall).toEqual({
      requested: 10,
      got: r.items.length,
      reason: 'not_enough_playable',
    });
  });

  it('충분하면 shortfall null이고 요청 수만큼만', async () => {
    const many = Array.from({ length: 8 }, (_, i) => ({
      mbid: mbid(100 + i),
      artist: 'Radiohead',
      artistMbid: RH,
      title: `Song ${i}`,
      releaseYear: 1997,
    }));
    const { ports } = setup(
      world({
        catalog: [SEED, ...many],
        links: Object.fromEntries(
          many.map((s, i) => [s.mbid, [link(`vid${String(i).padStart(8, '0')}`)]]),
        ),
        lbSimilar: many,
        aiCandidates: [],
      }),
    );
    const r = await recommend(ports, req({ count: 5 }), { uid: 'u1' });
    if (!r.ok) throw new Error('fail');
    expect(r.items).toHaveLength(5);
    expect(r.shortfall).toBeNull();
  });

  it('예비 곡(spares)은 남는 후보에서만 더 고르고, 요청 수를 채웠으면 조회·검색하지 않음 (D-031)', async () => {
    const many = Array.from({ length: 7 }, (_, i) => ({
      mbid: mbid(200 + i),
      artist: 'Radiohead',
      artistMbid: RH,
      title: `Spare ${i}`,
      releaseYear: 1997,
    }));
    const { ports, calls } = setup(
      world({
        catalog: [SEED, ...many],
        links: Object.fromEntries(
          many.map((s, i) => [s.mbid, [link(`spr${String(i).padStart(8, '0')}`)]]),
        ),
        lbSimilar: [...many, AIRBAG],
        aiCandidates: [],
        searchResults: { 'Radiohead Airbag': ['airbagSrch1'] },
      }),
    );
    const r = await recommend(ports, req({ count: 5 }), { uid: 'u1' }, { spares: 5 });
    if (!r.ok) throw new Error('fail');
    // 재생할 수 있는 7곡: 요청 5 + 예비 2. 예비 3곡이 모자라도 조회·검색은 하지 않음
    expect(r.items).toHaveLength(7);
    expect(r.shortfall).toBeNull();
    expect(calls.filter((c) => c.startsWith('getRecording:') || c.startsWith('search:'))).toEqual(
      [],
    );
  });

  it('기준 곡이 없거나 못 찾으면 실패 이유와 request_parse_failed', async () => {
    const a = setup(world());
    expect(await recommend(a.ports, req({ seed: null }), { uid: 'u1' })).toEqual({
      ok: false,
      reason: 'no_seed',
    });
    expect(a.events[0]).toMatchObject({
      type: 'request_parse_failed',
      attrs: { reason: 'no_seed' },
    });

    const b = setup(world({ catalog: [] }));
    expect(
      await recommend(b.ports, req({ seed: { artist: 'Nobody', title: 'Nothing' } }), {
        uid: 'u1',
      }),
    ).toEqual({
      ok: false,
      reason: 'seed_not_found',
    });
    expect(
      b.events.some(
        (e) => e.type === 'request_parse_failed' && e.attrs.reason === 'seed_not_found',
      ),
    ).toBe(true);
    expect(b.calls.filter((c) => c.startsWith('llm'))).toHaveLength(0);
  });
});

describe('recommend — 조회 순서: 곡 목록 → 음악 데이터 링크 → 검색', () => {
  const w = () =>
    world({
      recordings: { [LUCKY.mbid]: { youtubeVideoIds: ['luckyMB0001'] } },
      videos: {
        luckyMB0001: video('luckyMB0001', 'Radiohead - Lucky (Official Video)'),
        airbagSrch1: video('airbagSrch1', 'Radiohead - Airbag (Official Video)'),
      },
      searchResults: { 'Radiohead Airbag': ['airbagSrch1'] },
    });

  it('곡 목록에서 재생할 수 있는 곡은 조회하지 않고, 음악 데이터 링크가 있으면 검색하지 않으며, 없을 때만 검색', async () => {
    const { ports, calls, saved } = setup(w());
    const r = await recommend(ports, req(), { uid: 'u1' });
    if (!r.ok) throw new Error('fail');
    // 곡 목록에 있는 곡(No Surprises)은 조회하지 않음
    expect(calls).not.toContain(`getRecording:${NO_SURPRISES.mbid}`);
    // 곡 목록 확인(links)이 어떤 조회보다 먼저
    const firstLinks = calls.findIndex((c) => c.startsWith('links:'));
    const firstLookup = calls.findIndex((c) => c.startsWith('getRecording:'));
    expect(firstLinks).toBeGreaterThanOrEqual(0);
    expect(firstLinks).toBeLessThan(firstLookup);
    // Lucky: 음악 데이터 링크 → videos.list, 검색 없음
    const luckyRec = calls.indexOf(`getRecording:${LUCKY.mbid}`);
    expect(calls[luckyRec + 1]).toBe('videos:luckyMB0001');
    expect(calls).not.toContain('search:Radiohead Lucky');
    // Airbag: 음악 데이터 링크 없음 → 검색 → videos.list
    const airbagRec = calls.indexOf(`getRecording:${AIRBAG.mbid}`);
    const airbagSearch = calls.indexOf('search:Radiohead Airbag');
    expect(airbagRec).toBeGreaterThan(-1);
    expect(airbagSearch).toBeGreaterThan(airbagRec);
    expect(calls[airbagSearch + 1]).toBe('videos:airbagSrch1');
    // 찾은 연결은 곡 목록에 저장되고 결과에 들어감
    expect(saved).toEqual([`${LUCKY.mbid}:luckyMB0001`, `${AIRBAG.mbid}:airbagSrch1`]);
    expect(r.items.map((i) => i.videoId)).toEqual(
      expect.arrayContaining(['luckyMB0001', 'airbagSrch1']),
    );
  });

  it('검색을 끄면(밤 미리 만들기, T44) 음악 데이터 링크까지만 쓰고 검색하지 않으며 검색 사용으로 기록하지 않음', async () => {
    const { ports, calls, events } = setup(w());
    const r = await recommend(ports, req(), { uid: 'u1' }, { search: false });
    if (!r.ok) throw new Error('fail');
    expect(calls.filter((c) => c.startsWith('search:'))).toEqual([]);
    expect(r.items.map((i) => i.videoId)).toContain('luckyMB0001');
    expect(r.items.map((i) => i.title)).not.toContain('Airbag');
    const lookup = events.find((e) => e.type === 'recommend_step' && e.attrs['step'] === 'lookup');
    expect(lookup?.attrs['usedSearch']).not.toBe(true);
  });

  it('사용자 검색 한도가 소진되면 검색하지 않음(더 시도하지도 않음)', async () => {
    const base = w();
    const { ports, calls } = setup({
      ...base,
      lbSimilar: [NO_SURPRISES, AIRBAG, LET_DOWN],
      searchBudgetLeft: 0,
    });
    const r = await recommend(ports, req(), { uid: 'u1' });
    if (!r.ok) throw new Error('fail');
    const searches = calls.filter((c) => c.startsWith('search:'));
    // 한도 초과는 첫 시도에서 알 수 있다: 그 뒤 후보(Let Down)는 검색하지 않음
    expect(searches).toEqual(['search:Radiohead Airbag']);
    expect(calls).not.toContain('videos:airbagSrch1');
    expect(r.items.map((i) => i.title)).not.toContain('Airbag');
  });
});

describe('recommend — 라이브·커버·리믹스는 요청 조건이 있을 때만', () => {
  it('라이브 연결만 있는 곡은 기본 제외, include.live면 포함', async () => {
    const off = setup(world());
    const r1 = await recommend(off.ports, req(), { uid: 'u1' });
    if (!r1.ok) throw new Error('fail');
    expect(r1.items.map((i) => i.title)).not.toContain('Paranoid Android');

    const on = setup(world());
    const r2 = await recommend(
      on.ports,
      req({ include: { live: true, cover: false, remix: false } }),
      { uid: 'u1' },
    );
    if (!r2.ok) throw new Error('fail');
    expect(r2.items.find((i) => i.title === 'Paranoid Android')?.kind).toBe('live');
  });

  it.each(['cover', 'remix'] as const)('%s 연결도 요청 조건이 있을 때만', async (kind) => {
    const w = world({ links: { ...world().links, [PARANOID.mbid]: [link('paranoidX01', kind)] } });
    const r1 = await recommend(setup(w).ports, req(), { uid: 'u1' });
    const r2 = await recommend(
      setup(w).ports,
      req({ include: { live: false, cover: kind === 'cover', remix: kind === 'remix' } }),
      { uid: 'u1' },
    );
    if (!r1.ok || !r2.ok) throw new Error('fail');
    expect(r1.items.map((i) => i.videoId)).not.toContain('paranoidX01');
    expect(r2.items.map((i) => i.videoId)).toContain('paranoidX01');
  });
});

describe('recommend — 조회의 예외 경로', () => {
  const w = (over: Partial<World> = {}) =>
    world({
      recordings: { [LUCKY.mbid]: { youtubeVideoIds: ['luckyMB0001'] } },
      videos: {
        luckyMB0001: video('luckyMB0001', 'Radiohead - Lucky (Official Video)'),
        airbagSrch1: video('airbagSrch1', 'Radiohead - Airbag (Official Video)'),
      },
      searchResults: { 'Radiohead Airbag': ['airbagSrch1'] },
      ...over,
    });

  it('이미 다른 연결(막힘·거절·다른 곡)이 있는 영상은 저장도 안 되고 결과에도 안 나옴', async () => {
    const { ports } = setup(w({ alreadyLinked: ['luckyMB0001'] }));
    const r = await recommend(ports, req(), { uid: 'u1' });
    if (!r.ok) throw new Error('fail');
    expect(r.items.map((i) => i.videoId)).not.toContain('luckyMB0001');
  });

  it('YouTube 단위 한도에 닿으면 조회 전체를 멈추고(다음 후보도 안 봄) 있는 것으로 결과를 냄', async () => {
    const { ports, calls } = setup(
      w({ ytUnitsExhausted: true, lbSimilar: [NO_SURPRISES, LUCKY, AIRBAG] }),
    );
    const r = await recommend(ports, req(), { uid: 'u1' });
    if (!r.ok) throw new Error('fail');
    // Lucky의 videos.list에서 한도 → Airbag은 조회하지 않음
    expect(calls.filter((c) => c.startsWith('getRecording:'))).toEqual([
      `getRecording:${LUCKY.mbid}`,
    ]);
    expect(calls.filter((c) => c.startsWith('search:'))).toHaveLength(0);
    expect(r.items.map((i) => i.title)).toContain('No Surprises');
  });

  it('요청 하나에서 검색은 최대 3번', async () => {
    const extra = Array.from({ length: 6 }, (_, i) => ({
      ...LET_DOWN,
      mbid: mbid(200 + i),
      title: `Extra ${i}`,
    }));
    const { ports, calls } = setup(w({ lbSimilar: [NO_SURPRISES, ...extra] }));
    const getRec = ports.music.getRecording;
    ports.music.getRecording = async (id) => {
      const e = extra.find((x) => x.mbid === id);
      if (!e) return getRec(id);
      calls.push(`getRecording:${id}`);
      return {
        mbid: e.mbid,
        title: e.title,
        artist: e.artist,
        artistMbid: e.artistMbid,
        firstReleaseYear: 1997,
        youtubeVideoIds: [],
        workMbids: [],
        genres: [],
        tags: [],
      };
    };
    await recommend(ports, req(), { uid: 'u1' });
    expect(calls.filter((c) => c.startsWith('search:'))).toHaveLength(3);
  });

  it('ListenBrainz 장애·AI 후보 실패는 그 출처만 건너뛰고 결과를 냄', async () => {
    const { ports, events } = setup(
      w({ down: ['listenbrainz', 'ai_candidates'], aiCandidates: [] }),
    );
    // 다른 출처: 비슷한 아티스트의 곡 목록 내 곡
    ports.music.similarArtists = async () => [{ mbid: RH, name: 'Radiohead', score: 1 }];
    ports.songs.byArtists = async () => [NO_SURPRISES];
    const r = await recommend(ports, req(), { uid: 'u1' });
    if (!r.ok) throw new Error('fail');
    expect(r.items.map((i) => i.title)).toEqual(['No Surprises']);
    const wheres = events.filter((e) => e.type === 'error').map((e) => e.attrs.where);
    expect(wheres).toEqual(expect.arrayContaining(['recommend.source', 'recommend.ai_candidates']));
  });

  it('기준 곡이 곡 목록에 없으면 MusicBrainz에서 제목·아티스트가 모두 같은 것만 (다른 아티스트의 같은 제목은 안 됨)', async () => {
    const cover = {
      mbid: mbid(900),
      title: 'Karma Police',
      artist: 'Some Cover Band',
      artistMbid: null,
    };
    const a = setup(w({ catalog: [NO_SURPRISES], mbSearch: [cover] }));
    expect(await recommend(a.ports, req(), { uid: 'u1' })).toEqual({
      ok: false,
      reason: 'seed_not_found',
    });

    const real = { mbid: mbid(901), title: 'Karma Police', artist: 'Radiohead', artistMbid: RH };
    const b = setup(w({ catalog: [NO_SURPRISES], mbSearch: [cover, real] }));
    const r = await recommend(b.ports, req(), { uid: 'u1' });
    if (!r.ok) throw new Error('fail');
    expect(r.seed.songId).toBe(mbid(901));
  });
});

describe('recommend — AI 없는 방식 (절약 모드·키 없음·AI 오류, T22b)', () => {
  const PORTISHEAD = {
    mbid: mbid(20),
    artist: 'Portishead',
    artistMbid: null,
    title: 'Glory Box',
    releaseYear: 1994,
  };
  const variety = () =>
    world({
      catalog: [SEED, NO_SURPRISES, PARANOID, PORTISHEAD],
      links: {
        [SEED.mbid]: [link('seedVideo01')],
        [NO_SURPRISES.mbid]: [link('noSurp00001')],
        [PARANOID.mbid]: [link('paranoid001')],
        [PORTISHEAD.mbid]: [link('gloryBox001')],
      },
      // 점수 순: No Surprises, Paranoid Android(같은 아티스트), Glory Box
      lbSimilar: [NO_SURPRISES, PARANOID, PORTISHEAD],
    });

  it.each(['saving', 'no_key'] as const)(
    '%s: AI 호출 0건, 재생목록은 나오고 같은 아티스트가 연달아 나오지 않는다',
    async (mode) => {
      const { ports, calls, events } = setup(variety());
      const r = await recommend(ports, req({ count: 5 }), { uid: 'u1' }, { ai: { mode } });
      if (!r.ok) throw new Error('fail');
      expect(calls.filter((c) => c.startsWith('llm.'))).toEqual([]);
      expect(r.items.map((i) => i.title)).toEqual([
        'No Surprises',
        'Glory Box',
        'Paranoid Android',
      ]);
      expect(r.items[0]?.reason).toBe('People who play Karma Police also play this.');
      expect(events.filter((e) => e.type === 'ai_fallback').map((e) => e.attrs)).toEqual([
        { reason: mode },
      ]);
      expect(stepOf(events, 'rule_pick')).toMatchObject({ candidates: 3 });
      expect(stepOf(events, 'ai_pick')).toBeUndefined();
    },
  );

  it('AI 비용 상한에 닿으면 절약 모드를 켜고(onLimit) 그 요청은 AI 없이 끝낸다', async () => {
    const w = variety();
    const { ports, calls, events } = setup(w);
    ports.llm = {
      structured: async (q) => {
        calls.push(q.op);
        throw new BudgetExceededError('service', 'aiCostMicroUsd', 3_000_000, 3_000_000, NOW);
      },
    };
    let limitHit = 0;
    const r = await recommend(
      ports,
      req({ count: 5 }),
      { uid: 'u1' },
      { ai: { mode: 'on', onLimit: async () => void limitHit++ } },
    );
    if (!r.ok) throw new Error('fail');
    expect(limitHit).toBe(1);
    // 후보 단계에서 한 번 실패한 뒤 고르기 단계는 AI를 부르지 않는다
    expect(calls.filter((c) => c.startsWith('llm.'))).toEqual(['llm.candidates']);
    expect(r.items).toHaveLength(3);
    expect(events.filter((e) => e.type === 'ai_fallback').map((e) => e.attrs)).toEqual([
      { reason: 'saving' },
    ]);
  });

  it('AI 오류(고르기 실패)여도 같은 아티스트가 연달아 나오지 않는다', async () => {
    const w = variety();
    w.pick = () => {
      throw new Error('llm down');
    };
    const { ports } = setup(w);
    const r = await recommend(ports, req({ count: 5 }), { uid: 'u1' });
    if (!r.ok) throw new Error('fail');
    const artists = r.items.map((i) => i.artist);
    for (let i = 1; i < artists.length - 1; i++) expect(artists[i]).not.toBe(artists[i - 1]);
    expect(r.items.map((i) => i.title)).toEqual(['No Surprises', 'Glory Box', 'Paranoid Android']);
  });

  it('한국어 화면은 한국어 고정 문장', async () => {
    const { ports } = setup(variety());
    const r = await recommend(
      ports,
      req({ count: 5, locale: 'ko' }),
      { uid: 'u1' },
      {
        ai: { mode: 'no_key' },
      },
    );
    if (!r.ok) throw new Error('fail');
    expect(r.items[0]?.reason).toBe('「Karma Police」 청취자들이 함께 듣는 곡이에요.');
  });
});

describe('recommend — 미리 계산한 방식 (T30, D-047)', () => {
  const ART_A = '11111111-1111-4111-8111-111111111111';
  const ART_B = '22222222-2222-4222-8222-222222222222';
  const CLOSE = {
    mbid: mbid(30),
    artist: 'Muse',
    artistMbid: ART_A,
    title: 'Unintended',
    releaseYear: 1999,
  };
  const CLOSE2 = { ...CLOSE, mbid: mbid(31), title: 'Sunburn' };
  const FAR = {
    mbid: mbid(32),
    artist: 'Trap Star',
    artistMbid: ART_B,
    title: 'Bounce',
    releaseYear: 2019,
  };
  const OTHER = { ...CLOSE, mbid: mbid(33), artist: 'Travis', artistMbid: ART_B, title: 'Writing' };
  const vec = (tags: string[], year: number) => {
    const v = toVector(
      tags.map((name) => ({ name, source: 'musicbrainz' as const })),
      year,
    );
    return { w: toSparse(v.tags), decade: v.decade };
  };
  function precomputedWorld() {
    const w = world({
      catalog: [SEED, CLOSE, CLOSE2, FAR, OTHER],
      links: {
        [SEED.mbid]: [link('seedVideo01')],
        [CLOSE.mbid]: [link('close000001')],
        [CLOSE2.mbid]: [link('close000002')],
        [FAR.mbid]: [link('far00000001')],
        [OTHER.mbid]: [link('other000001')],
      },
      // ListenBrainz 순서는 먼 곡이 먼저: 숫자 묶음이 순서를 바꿔야 한다
      lbSimilar: [FAR, CLOSE, CLOSE2, OTHER],
    });
    const s = setup(w);
    s.ports.precomputed = {
      similar: async (a) =>
        a === RH
          ? [
              { artistMbid: ART_A, score: 80 },
              { artistMbid: ART_B, score: 40 },
            ]
          : null,
      vectors: async (ids) =>
        new Map(
          ids.flatMap(
            (
              id,
            ): [
              string,
              { songId: string; w: Record<string, number>; decade: number | null }[],
            ][] => {
              if (id === RH)
                return [
                  [id, [{ songId: SEED.mbid, ...vec(['alternative rock', 'art rock'], 1997) }]],
                ];
              if (id === ART_A)
                return [
                  [
                    id,
                    [
                      { songId: CLOSE.mbid, ...vec(['alternative rock', 'art rock'], 1999) },
                      { songId: CLOSE2.mbid, ...vec(['alternative rock'], 1999) },
                    ],
                  ],
                ];
              if (id === ART_B)
                return [
                  [
                    id,
                    [
                      { songId: FAR.mbid, ...vec(['trap'], 2019) },
                      { songId: OTHER.mbid, ...vec(['britpop', 'rock'], 2001) },
                    ],
                  ],
                ];
              return [];
            },
          ),
        ),
    };
    return s;
  }

  it('미리 계산 경로(AI를 쓸 수 없을 때)에서 AI 호출 0건, 가까운 태그 곡이 먼 곡보다 앞, 같은 아티스트 연속 없음, 태그 이유 문장', async () => {
    const { ports, calls, events } = precomputedWorld();
    const r = await recommend(ports, req({ count: 5 }), { uid: 'u1' }, { mode: 'precomputed' });
    if (!r.ok) throw new Error('fail');
    expect(calls.filter((c) => c.startsWith('llm.'))).toEqual([]);
    expect(r.usedAi).toBe(false); // 현황판 "AI 없이"(T35)
    const titles = r.items.map((i) => i.title);
    expect(titles.indexOf('Unintended')).toBeLessThan(titles.indexOf('Bounce'));
    for (let i = 1; i < r.items.length; i++) {
      // 바로 앞과 같은 아티스트가 아닌 후보가 남아 있는 동안은 섞인다
      if (r.items[i]?.artist === r.items[i - 1]?.artist) {
        expect(r.items.slice(i).every((x) => x.artist === r.items[i]?.artist)).toBe(true);
      }
    }
    expect(r.items.find((i) => i.title === 'Unintended')?.reason).toBe(
      'Similar alternative rock · art rock sound, also from the 90s.',
    );
    // 겹치는 태그가 없는 곡은 출처 문장
    expect(r.items.find((i) => i.title === 'Bounce')?.reason).toMatch(/also play this|similar to/);
    expect(events.some((e) => e.type === 'ai_fallback')).toBe(false);
  });

  it('후보가 모자라면 모자란 대로 이유와 함께 돌려준다', async () => {
    const { ports } = precomputedWorld();
    const r = await recommend(ports, req({ count: 10 }), { uid: 'u1' }, { mode: 'precomputed' });
    if (!r.ok) throw new Error('fail');
    expect(r.items).toHaveLength(4);
    expect(r.shortfall).toEqual({ requested: 10, got: 4, reason: 'not_enough_playable' });
    // 모든 곡에 이유 문장
    expect(r.items.every((i) => (i.reason ?? '').length > 0)).toBe(true);
  });

  it('미리 계산한 값이 없으면 요청 때 ListenBrainz 비슷한 아티스트로 대신한다', async () => {
    const { ports } = precomputedWorld();
    if (ports.precomputed) ports.precomputed.similar = async () => null;
    const asked: string[] = [];
    ports.music.similarArtists = async (m) => {
      asked.push(m);
      return [{ mbid: ART_A, name: 'Muse', score: 1 }];
    };
    ports.songs.byArtists = async (ids) => (ids.includes(ART_A) ? [CLOSE, CLOSE2] : []);
    const r = await recommend(ports, req({ count: 3 }), { uid: 'u1' }, { mode: 'precomputed' });
    expect(r.ok).toBe(true);
    expect(asked).toEqual([RH]);
  });

  it('기준 곡 숫자 묶음이 없으면 MusicBrainz 녹음으로 한 번 만들고, 있으면 묻지 않는다', async () => {
    const withStored = precomputedWorld();
    await recommend(withStored.ports, req({ count: 3 }), { uid: 'u1' }, { mode: 'precomputed' });
    expect(withStored.calls.filter((c) => c === `getRecording:${SEED.mbid}`)).toHaveLength(0);

    const missing = precomputedWorld();
    const pc = missing.ports.precomputed;
    if (!pc) throw new Error('no precomputed');
    const orig = pc.vectors;
    pc.vectors = async (ids) => {
      const m = await orig(ids);
      m.delete(RH);
      return m;
    };
    missing.ports.music.getRecording = async (id) => {
      missing.calls.push(`getRecording:${id}`);
      return {
        mbid: id,
        title: SEED.title,
        artist: SEED.artist,
        artistMbid: RH,
        firstReleaseYear: 1997,
        youtubeVideoIds: [],
        workMbids: [],
        genres: [{ name: 'alternative rock', source: 'musicbrainz', count: 5 }],
        tags: [{ name: 'art rock', source: 'musicbrainz', count: 2 }],
      };
    };
    const r = await recommend(
      missing.ports,
      req({ count: 5 }),
      { uid: 'u1' },
      { mode: 'precomputed' },
    );
    expect(missing.calls.filter((c) => c === `getRecording:${SEED.mbid}`)).toHaveLength(1);
    if (!r.ok) throw new Error('fail');
    const titles = r.items.map((i) => i.title);
    expect(titles.indexOf('Unintended')).toBeLessThan(titles.indexOf('Bounce'));
  });

  it('미리 계산 읽기 중 한도·긴급 정지는 삼키지 않고 올린다', async () => {
    const { ports } = precomputedWorld();
    const pc = ports.precomputed;
    if (!pc) throw new Error('no precomputed');
    pc.similar = async () => {
      throw new BudgetExceededError('service', 'musicDataCalls', 1, 1, NOW);
    };
    await expect(
      recommend(ports, req({ count: 3 }), { uid: 'u1' }, { mode: 'precomputed' }),
    ).rejects.toBeInstanceOf(BudgetExceededError);
  });

  it('기준 곡 아티스트의 다른 곡은 2곡까지만', async () => {
    const extra = [40, 41, 42, 43].map((n) => ({
      mbid: mbid(n),
      artist: 'Radiohead',
      artistMbid: RH,
      title: `RH Song ${n}`,
      releaseYear: 1997,
    }));
    const s = precomputedWorld();
    const w = world({
      catalog: [SEED, ...extra, CLOSE],
      links: Object.fromEntries(
        [SEED, ...extra, CLOSE].map((x, i) => [x.mbid, [link(`vid${String(i).padStart(8, '0')}`)]]),
      ),
      lbSimilar: [...extra, CLOSE],
    });
    const t = setup(w);
    if (s.ports.precomputed) t.ports.precomputed = s.ports.precomputed;
    const r = await recommend(t.ports, req({ count: 5 }), { uid: 'u1' }, { mode: 'precomputed' });
    if (!r.ok) throw new Error('fail');
    expect(r.items.filter((i) => i.artist === 'Radiohead')).toHaveLength(2);
  });

  it('상한은 곡 수의 20%(최소 2): 15곡이면 기준 아티스트 3곡까지', async () => {
    const extra = Array.from({ length: 6 }, (_, k) => ({
      mbid: mbid(50 + k),
      artist: 'Radiohead',
      artistMbid: RH,
      title: `RH Track ${k}`,
      releaseYear: 1997,
    }));
    const others = Array.from({ length: 14 }, (_, k) => ({
      mbid: mbid(70 + k),
      artist: `Other ${k}`,
      artistMbid: null,
      title: `Other Song ${k}`,
      releaseYear: 1997,
    }));
    const all = [SEED, ...extra, ...others];
    const { ports } = setup(
      world({
        catalog: all,
        links: Object.fromEntries(
          all.map((x, i) => [x.mbid, [link(`vv${String(i).padStart(9, '0')}`)]]),
        ),
        lbSimilar: [...extra, ...others],
      }),
    );
    const r = await recommend(ports, req({ count: 15 }), { uid: 'u1' }, { mode: 'precomputed' });
    if (!r.ok) throw new Error('fail');
    expect(r.items.slice(0, 15).filter((i) => i.artist === 'Radiohead')).toHaveLength(3);
  });

  it('mode ai면 예전처럼 AI가 고른다', async () => {
    const { ports, calls } = precomputedWorld();
    await recommend(ports, req({ count: 3 }), { uid: 'u1' }, { mode: 'ai' });
    expect(calls).toContain('llm.pick');
  });
});

describe('같이 담긴 곡 출처 (T40, SPEC 4.3a)', () => {
  it('다른 출처가 비어도 같이 담긴 곡이 후보가 되고, AI 없이 고르면 "같이 담긴 곡" 문장', async () => {
    const { ports, calls } = setup(world({ lbSimilar: [], aiCandidates: [] }));
    const asked: string[] = [];
    ports.cooccur = async (id) => {
      asked.push(id);
      return [{ songId: NO_SURPRISES.mbid, weight: 5 }];
    };
    const r = await recommend(ports, req({ count: 1 }), { uid: 'u1' }, { mode: 'precomputed' });
    if (!r.ok) throw new Error('fail');
    expect(asked).toEqual([SEED.mbid]);
    expect(r.items.map((i) => i.title)).toEqual(['No Surprises']);
    expect(r.items[0]?.reason).toBe('Often saved in sets with Karma Police.');
    expect(calls.filter((c) => c.startsWith('llm.'))).toEqual([]);
  });

  it('곡 목록에 없는 곡 ID는 건너뛰고, 집계를 못 읽어도 추천은 계속(오류만 남김)', async () => {
    const { ports } = setup(world({ aiCandidates: [] }));
    ports.cooccur = async () => [{ songId: 'not-in-catalog', weight: 9 }];
    const r = await recommend(ports, req({ count: 1 }), { uid: 'u1' }, { mode: 'precomputed' });
    expect(r.ok).toBe(true);
    const down = setup(world({ aiCandidates: [] }));
    // 집계는 Firestore 읽기라 어떤 오류든 건너뛰고 오류만 남긴다
    down.ports.cooccur = async () => {
      throw new Error('firestore unavailable');
    };
    expect(
      (await recommend(down.ports, req({ count: 1 }), { uid: 'u1' }, { mode: 'precomputed' })).ok,
    ).toBe(true);
    expect(down.events).toContainEqual(
      expect.objectContaining({
        type: 'error',
        attrs: { code: 'error', where: 'recommend.cooccur' },
      }),
    );
  });
});

describe('정보가 적은 기준 곡 (T38, SPEC 4.4)', () => {
  const LI = 'li-000000000000000000000001';
  const CH = 'UCbeatChannel000000000001';
  const MUSE = '11111111-1111-4111-8111-111111111111';
  const ON_CHANNEL = {
    mbid: mbid(40),
    artist: 'Beat Maker',
    artistMbid: null,
    title: 'Night Drive',
    releaseYear: 2023,
  };
  const BY_LABEL = {
    mbid: mbid(41),
    artist: 'Muse',
    artistMbid: MUSE,
    title: 'Hysteria',
    releaseYear: 2003,
  };
  const SIMILAR = {
    mbid: mbid(42),
    artist: 'Placebo',
    artistMbid: '33333333-3333-4333-8333-333333333333',
    title: 'Every You Every Me',
    releaseYear: 1998,
  };
  const SAVED_WITH = {
    mbid: mbid(43),
    artist: 'Interpol',
    artistMbid: null,
    title: 'Evil',
    releaseYear: 2004,
  };
  const vec = (tags: string[], year: number) => {
    const v = toVector(
      tags.map((name) => ({ name, source: 'musicbrainz' as const })),
      year,
    );
    return { w: toSparse(v.tags), decade: v.decade };
  };
  function lowInfoWorld(label: string | null = 'muse') {
    const s = setup(
      world({
        catalog: [SEED, ON_CHANNEL, BY_LABEL, SIMILAR, SAVED_WITH],
        links: {
          [ON_CHANNEL.mbid]: [link('onChannel01')],
          [BY_LABEL.mbid]: [link('byLabel0001')],
          [SIMILAR.mbid]: [link('similar0001')],
          [SAVED_WITH.mbid]: [link('savedWith01')],
        },
      }),
    );
    const asked: string[] = [];
    s.ports.lowInfoSeed = async (id) =>
      id === LI
        ? {
            channelId: CH,
            videoTitle: 'Some Upload (Official)',
            channelTitle: 'Beat Channel',
            labelArtist: label,
          }
        : null;
    s.ports.channelSongs = async (ch, limit) => {
      asked.push(`channel:${ch}:${limit}`);
      // 기준 곡 자신(정보가 적은 곡)도 같은 채널에 있다: 후보에서 빠져야 한다
      return ch === CH ? [LI, ON_CHANNEL.mbid] : [];
    };
    s.ports.artistSongs = async (name) => {
      asked.push(`artist:${name}`);
      return name === 'muse' ? [BY_LABEL] : [];
    };
    s.ports.cooccur = async (id) => {
      asked.push(`cooccur:${id}`);
      return [{ songId: SAVED_WITH.mbid, weight: 4 }];
    };
    s.ports.precomputed = {
      similar: async (a) => (a === MUSE ? [{ artistMbid: SIMILAR.artistMbid, score: 90 }] : null),
      vectors: async (ids) =>
        new Map(
          ids.flatMap(
            (
              id,
            ): [
              string,
              { songId: string; w: Record<string, number>; decade: number | null }[],
            ][] =>
              id === MUSE
                ? [[id, [{ songId: BY_LABEL.mbid, ...vec(['alternative rock'], 2003) }]]]
                : id === SIMILAR.artistMbid
                  ? [[id, [{ songId: SIMILAR.mbid, ...vec(['alternative rock'], 1998) }]]]
                  : [],
          ),
        ),
    };
    return { ...s, asked };
  }
  const lowReq = (over: Partial<ParsedRequest> = {}) =>
    req({ seed: null, lowInfoSeedId: LI, ...over });

  it('같은 채널·확인한 아티스트와 가까운 곡·같이 담긴 곡이 후보가 되고, AI·외부 호출 0건, 이름 없는 이유 문장', async () => {
    const { ports, calls, asked, events } = lowInfoWorld();
    const r = await recommend(ports, lowReq({ count: 4 }), { uid: 'u1' }, { mode: 'ai' });
    if (!r.ok) throw new Error('fail');
    expect(asked).toEqual([`channel:${CH}:30`, 'artist:muse', `cooccur:${LI}`]);
    expect(new Set(r.items.map((i) => i.title))).toEqual(
      new Set(['Night Drive', 'Hysteria', 'Every You Every Me', 'Evil']),
    );
    expect(r.items.map((i) => i.songId)).not.toContain(LI);
    // AI 설정이어도 AI를 부르지 않고, 음악 데이터·YouTube도 부르지 않는다
    expect(calls.filter((c) => !c.startsWith('links:'))).toEqual([]);
    expect(r.usedAi).toBe(false);
    expect(r.pickedBy).toBe('rule');
    expect(events.some((e) => e.type === 'ai_fallback')).toBe(false);
    expect(r.seed).toEqual({
      songId: LI,
      artistMbid: null,
      artist: '',
      title: '',
      lowInfo: { videoTitle: 'Some Upload (Official)', channelTitle: 'Beat Channel' },
    });
    const reasons = Object.fromEntries(r.items.map((i) => [i.title, i.reason]));
    expect(reasons['Night Drive']).toBe('Uploaded on the same channel.');
    expect(reasons['Evil']).toBe('Often saved in sets with this video.');
    // 태그가 겹치면 태그 문장(이름 없음)
    expect(reasons['Every You Every Me']).toMatch(/alternative rock/i);
    for (const reason of Object.values(reasons)) expect(reason).not.toMatch(/muse/i);
  });

  it('한국어 화면은 한국어 이름 없는 문장, 확인한 이름이 없거나 곡 목록에 없으면 채널·같이 담긴 곡만', async () => {
    const { ports, asked } = lowInfoWorld(null);
    const r = await recommend(ports, lowReq({ count: 2, locale: 'ko' }), { uid: 'u1' });
    if (!r.ok) throw new Error('fail');
    expect(asked).not.toContainEqual(expect.stringMatching(/^artist:/));
    expect(Object.fromEntries(r.items.map((i) => [i.title, i.reason]))).toEqual({
      'Night Drive': '같은 채널에 올라온 곡이에요.',
      Evil: '이 영상과 재생목록에 같이 담긴 곡이에요.',
    });
    const other = lowInfoWorld('nobody known');
    const r2 = await recommend(other.ports, lowReq({ count: 10 }), { uid: 'u1' });
    if (!r2.ok) throw new Error('fail');
    expect(r2.items.map((i) => i.title).sort()).toEqual(['Evil', 'Night Drive']);
    expect(r2.shortfall).toEqual({ requested: 10, got: 2, reason: 'not_enough_playable' });
  });

  it('정보가 적은 곡이 아니거나 재생할 연결이 없으면 seed_not_found, 보조 읽기가 실패해도 나머지 출처로 고른다', async () => {
    const { ports, events } = lowInfoWorld();
    const r = await recommend(ports, lowReq({ lowInfoSeedId: 'li-unknown' }), { uid: 'u1' });
    expect(r).toEqual({ ok: false, reason: 'seed_not_found' });
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'request_parse_failed',
        attrs: { reason: 'seed_not_found' },
      }),
    );
    const down = lowInfoWorld();
    down.ports.channelSongs = async () => {
      throw new Error('firestore unavailable');
    };
    const r2 = await recommend(down.ports, lowReq({ count: 3 }), { uid: 'u1' });
    if (!r2.ok) throw new Error('fail');
    expect(r2.items.map((i) => i.title)).not.toContain('Night Drive');
    expect(r2.items.length).toBe(3);
    expect(down.events).toContainEqual(
      expect.objectContaining({
        type: 'error',
        attrs: { code: 'error', where: 'recommend.channel' },
      }),
    );
  });

  it('확인한 아티스트의 곡은 보이는 목록에 2곡까지만(기준 곡 아티스트 상한), 이름은 결과에 없음', async () => {
    const more = [50, 51, 52, 53].map((n) => ({
      ...BY_LABEL,
      mbid: mbid(n),
      title: `Muse Song ${n}`,
    }));
    const s = lowInfoWorld();
    s.ports.channelSongs = async () => [];
    s.ports.cooccur = async () => [];
    s.ports.artistSongs = async () => [BY_LABEL, ...more];
    s.ports.songs.byIds = async (ids) =>
      new Map(
        [BY_LABEL, SIMILAR, ...more].filter((x) => ids.includes(x.mbid)).map((x) => [x.mbid, x]),
      );
    s.ports.links = async (ids) => new Map(ids.map((id) => [id, [link(`v${id.slice(-10)}`)]]));
    const r = await recommend(s.ports, lowReq({ count: 10 }), { uid: 'u1' });
    if (!r.ok) throw new Error('fail');
    expect(r.items.filter((i) => i.artist === 'Muse')).toHaveLength(2);
    expect(r.items.map((i) => i.title)).toContain('Every You Every Me');
    expect(r.seed.artist).toBe('');
  });

  it('averageVector: 길이 1로 맞추고 연대는 가장 많은 것, 태그가 없으면 null', () => {
    const v = averageVector([
      { songId: 'a', ...vec(['rock'], 1997) },
      { songId: 'b', ...vec(['rock', 'pop'], 1995) },
      { songId: 'c', ...vec(['pop'], 2004) },
    ]);
    if (!v) throw new Error('null');
    const norm = Math.sqrt(v.tags.reduce((a, x) => a + x * x, 0));
    expect(norm).toBeCloseTo(1, 3);
    expect(v.decade).toBe(1990);
    expect(averageVector([])).toBeNull();
    expect(averageVector([{ songId: 'x', w: {}, decade: 1990 }])).toBeNull();
  });
});
