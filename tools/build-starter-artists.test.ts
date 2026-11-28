import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { luceneQuote, parseArtist } from '../functions/src/adapters/musicbrainz.js';
import { artistsQuery, parseArtists } from '../functions/src/adapters/wikidata.js';
import {
  artistSearchQuery,
  buildList,
  officialChannelIds,
  parseKoInput,
  resolveArtists,
  selectGlobalCandidates,
  type Fetcher,
  parseSitewideArtists,
  pickKoreanArtist,
  wikidataArtistsQuery,
  wikidataChannels,
} from './build-starter-artists.ts';

const fixture = (name: string): unknown =>
  JSON.parse(
    readFileSync(join(import.meta.dirname, '..', 'tests', 'fixtures', 'music', name), 'utf8'),
  );

const A = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('ListenBrainz 전체 인기 순위 읽기', () => {
  it('녹화한 순위 응답을 위에서부터 순서대로 읽는다', () => {
    const top = parseSitewideArtists(fixture('lb-sitewide-artists.json'));
    expect(top.length).toBeGreaterThan(10);
    expect(top[0]).toEqual({ mbid: 'a74b1b7f-71a5-4011-9441-d0b5e4122711', name: 'Radiohead' });
  });

  it('아티스트 ID가 없거나 형식이 틀린 항목은 건너뛴다', () => {
    const top = parseSitewideArtists({
      payload: {
        artists: [
          { artist_mbid: null, artist_name: 'No Id', listen_count: 9 },
          { artist_name: 'Missing Field', listen_count: 8 },
          { artist_mbid: 'not-an-id', artist_name: 'Bad', listen_count: 7 },
          { artist_mbid: A(1), artist_name: 'Good', listen_count: 6 },
        ],
      },
    });
    expect(top).toEqual([{ mbid: A(1), name: 'Good' }]);
    expect(parseSitewideArtists(null)).toEqual([]);
  });

  it('녹화한 순위에서 ID가 빠진 항목은 건너뛰고 다음 순위가 올라온다', () => {
    const json = structuredClone(fixture('lb-sitewide-artists.json')) as {
      payload: { artists: { artist_mbid: string | null; artist_name: string }[] };
    };
    const [first, second] = json.payload.artists;
    if (!first || !second) throw new Error('녹화본에 2명 이상 필요');
    first.artist_mbid = null;
    const top = parseSitewideArtists(json);
    expect(top[0]).toEqual({ mbid: second.artist_mbid, name: second.artist_name });
    expect(top.map((a) => a.name)).not.toContain(first.artist_name);
  });
});

describe('공식 채널 판정은 서버 수집과 같다', () => {
  it('MusicBrainz 아티스트: 서버 parseArtist와 같은 채널을 고른다', () => {
    const json = fixture('mb-artist-radiohead.json');
    expect(officialChannelIds(json)).toEqual(parseArtist(json)?.youtubeChannelIds);
    expect(officialChannelIds(json).length).toBeGreaterThan(0);
  });

  it('@이름 주소·YouTube Music 채널·다른 사이트는 채널로 치지 않는다(서버가 쓰지 않음)', () => {
    const json = {
      id: A(2),
      name: 'X',
      relations: [
        { type: 'youtube', url: { resource: 'https://www.youtube.com/@someone' } },
        {
          type: 'youtube music',
          url: { resource: 'https://music.youtube.com/channel/UCaaaaaaaaaaaaaaaaaaaaaa' },
        },
        {
          type: 'official homepage',
          url: { resource: 'https://example.com/channel/UCbbbbbbbbbbbbbbbbbbbbbb' },
        },
      ],
    };
    expect(officialChannelIds(json)).toEqual([]);
    expect(parseArtist(json)?.youtubeChannelIds).toEqual([]);
  });

  it('ID·이름이 잘못된 응답은 서버처럼 채널 없음으로 본다', () => {
    const rel = [
      {
        type: 'youtube',
        url: { resource: 'https://www.youtube.com/channel/UCaaaaaaaaaaaaaaaaaaaaaa' },
      },
    ];
    for (const json of [
      { id: 'bad', name: 'X', relations: rel },
      { id: A(2), relations: rel },
    ]) {
      expect(officialChannelIds(json)).toEqual([]);
      expect(parseArtist(json)?.youtubeChannelIds ?? []).toEqual([]);
    }
  });

  it('Wikidata: 채널이 없거나 여럿인 경우도 서버와 같다', () => {
    const b = (artist: string, channel?: string) => ({
      artist: { value: artist },
      item: { value: 'http://www.wikidata.org/entity/Q1' },
      ...(channel ? { channel: { value: channel } } : {}),
    });
    const json = {
      results: {
        bindings: [
          b(A(1)),
          b(A(2), 'UCaaaaaaaaaaaaaaaaaaaaaa'),
          b(A(2), 'UCbbbbbbbbbbbbbbbbbbbbbb'),
          b(A(2), 'UCaaaaaaaaaaaaaaaaaaaaaa'),
          b(A(3), 'not-a-channel'),
        ],
      },
    };
    const server = parseArtists(json);
    const mine = wikidataChannels(json);
    for (const id of [A(1), A(2), A(3)])
      expect(mine.get(id) ?? []).toEqual(server.get(id)?.youtubeChannelIds ?? []);
    expect(mine.get(A(2))).toHaveLength(2);
  });

  it('Wikidata: 질의와 해석이 서버와 같다', () => {
    const ids = ['a74b1b7f-71a5-4011-9441-d0b5e4122711'];
    expect(wikidataArtistsQuery(ids)).toBe(artistsQuery(ids));
    const json = fixture('wd-artist-radiohead.json');
    const server = parseArtists(json);
    const mine = wikidataChannels(json);
    for (const id of ids)
      expect(mine.get(id) ?? []).toEqual(server.get(id)?.youtubeChannelIds ?? []);
  });
});

describe('한국 아티스트 이름 → MusicBrainz', () => {
  it('입력 파일: 주석·빈 줄을 건너뛰고, | 로 다른 이름, mbid= 로 직접 지정', () => {
    expect(
      parseKoInput(`# 주석\n\nIU | 아이유\n성시경 | Sung Si-kyung\nX | mbid=${A(3)}\n`),
    ).toEqual([
      { names: ['IU', '아이유'] },
      { names: ['성시경', 'Sung Si-kyung'] },
      { names: ['X'], mbid: A(3) },
    ]);
    expect(() => parseKoInput('Y | mbid=bad')).toThrow('mbid');
  });

  it('검색 질의는 이름마다 이름·별칭으로 찾고 따옴표를 이스케이프한다', () => {
    expect(artistSearchQuery(['IU', '아이유'])).toBe(
      `artist:${luceneQuote('IU')} OR alias:${luceneQuote('IU')} OR artist:${luceneQuote('아이유')} OR alias:${luceneQuote('아이유')}`,
    );
    expect(artistSearchQuery(['a"b'])).toContain('\\"');
  });

  it('녹화한 IU 검색: 같은 별칭을 가진 다른 나라 아티스트를 빼고 한국 IU를 고른다', () => {
    const r = pickKoreanArtist(fixture('mb-artist-search-iu.json'), ['IU', '아이유']);
    expect(r).toEqual({ ok: true, mbid: 'b9545342-1e6d-4dae-84ac-013374ad8d7c', name: 'IU' });
  });

  const cand = (n: number, name: string, extra: Record<string, unknown> = {}) => ({
    id: A(n),
    name,
    score: 100,
    ...extra,
  });

  it('이름이 맞는 한국 아티스트가 여럿이면 점수가 가장 높은 하나, 같으면 고르지 않는다', () => {
    const two = {
      artists: [
        cand(1, 'Rain', { country: 'KR', score: 100 }),
        cand(2, 'Rain', { area: { name: 'South Korea' }, score: 90 }),
      ],
    };
    expect(pickKoreanArtist(two, ['Rain'])).toMatchObject({ ok: true, mbid: A(1) });
    const tie = {
      artists: [
        cand(1, 'Rain', { country: 'KR' }),
        cand(2, 'Rain', { 'begin-area': { name: 'Seoul' } }),
      ],
    };
    expect(pickKoreanArtist(tie, ['Rain'])).toEqual({ ok: false, reason: 'ambiguous' });
  });

  it('점수가 같으면 종류가 사람·그룹인 후보를 고른다, 둘 다 사람이면 고르지 않는다', () => {
    const typed = {
      artists: [
        cand(1, 'IU', { country: 'KR' }),
        cand(2, 'IU', { country: 'KR', type: 'Character' }),
        cand(3, 'IU', { country: 'KR', type: 'Person' }),
      ],
    };
    expect(pickKoreanArtist(typed, ['IU'])).toMatchObject({ ok: true, mbid: A(3) });
    const twoPeople = {
      artists: [
        cand(1, 'IU', { country: 'KR', type: 'Person' }),
        cand(2, 'IU', { country: 'KR', type: 'Group' }),
      ],
    };
    expect(pickKoreanArtist(twoPeople, ['IU'])).toEqual({ ok: false, reason: 'ambiguous' });
  });

  it('한국 아티스트가 아니거나 이름이 맞지 않으면 고르지 않는다', () => {
    expect(pickKoreanArtist({ artists: [cand(1, 'Lisa', { country: 'TH' })] }, ['Lisa'])).toEqual({
      ok: false,
      reason: 'notFound',
    });
    expect(
      pickKoreanArtist({ artists: [cand(1, 'Lisa Ono', { country: 'KR' })] }, ['Lisa']),
    ).toEqual({ ok: false, reason: 'notFound' });
    // 별칭으로 맞으면 고른다(대소문자·공백 무시)
    expect(
      pickKoreanArtist(
        { artists: [cand(1, '아이유', { country: 'KR', aliases: [{ name: 'i u' }] })] },
        ['I  U'],
      ),
    ).toMatchObject({ ok: true, mbid: A(1), name: '아이유' });
  });
});

describe('목록 합치기', () => {
  const r = (n: number, name: string, hasChannel = true) => ({ mbid: A(n), name, hasChannel });

  it('한국 → 해외 순서, 채널 없는 아티스트는 빼고 이유를 남긴다', () => {
    const out = buildList({
      ko: [r(1, 'K1'), r(2, 'K2', false)],
      global: [r(10, 'G1'), r(11, 'G2', false), r(12, 'G3')],
      globalTarget: 5,
    });
    expect(out.artists).toEqual([
      { name: 'K1', mbid: A(1), group: 'ko' },
      { name: 'G1', mbid: A(10), group: 'global' },
      { name: 'G3', mbid: A(12), group: 'global' },
    ]);
    expect(out.dropped).toEqual([
      { name: 'K2', group: 'ko', reason: 'noChannel' },
      { name: 'G2', group: 'global', reason: 'noChannel' },
    ]);
  });

  it('해외는 목표 수만큼 위에서부터, 한국 목록에 있거나 겹친 아티스트는 한 번만', () => {
    const out = buildList({
      ko: [r(1, 'BTS'), r(1, 'BTS again')],
      global: [r(1, 'BTS'), r(10, 'G1'), r(10, 'G1 dup'), r(11, 'G2'), r(12, 'G3')],
      globalTarget: 2,
    });
    expect(out.artists.map((a) => a.mbid)).toEqual([A(1), A(10), A(11)]);
    expect(out.artists.filter((a) => a.group === 'global')).toHaveLength(2);
    expect(out.dropped).toEqual([
      { name: 'BTS again', group: 'ko', reason: 'duplicate' },
      { name: 'BTS', group: 'global', reason: 'duplicate' },
      { name: 'G1 dup', group: 'global', reason: 'duplicate' },
    ]);
  });
});

describe('채널 확인과 해외 후보 고르기 (가짜 응답)', () => {
  const CH = (c: string) => `https://www.youtube.com/channel/UC${c.repeat(22)}`;
  /** MusicBrainz 아티스트 응답(id·채널)과 Wikidata 채널을 정해 두는 가짜 요청 함수 */
  function fake(opts: {
    mb: Record<string, { id?: string; name: string; channel?: string }>;
    wd?: Record<string, string>;
  }) {
    const urls: string[] = [];
    const get: Fetcher = async (url) => {
      urls.push(url);
      const u = new URL(url);
      if (u.host === 'musicbrainz.org') {
        const req = u.pathname.split('/').pop() ?? '';
        const a = opts.mb[req];
        if (!a) throw new Error(`없는 아티스트 ${req}`);
        return {
          id: a.id ?? req,
          name: a.name,
          relations: a.channel ? [{ type: 'youtube', url: { resource: CH(a.channel) } }] : [],
        };
      }
      if (u.host === 'query.wikidata.org') {
        const q = u.searchParams.get('query') ?? '';
        return {
          results: {
            bindings: Object.entries(opts.wd ?? {})
              .filter(([id]) => q.includes(id))
              .map(([id, c]) => ({
                artist: { value: id },
                channel: { value: `UC${c.repeat(22)}` },
              })),
          },
        };
      }
      throw new Error(`예상 밖 요청 ${url}`);
    };
    return { get, urls };
  }

  it('MusicBrainz에 채널이 없고 Wikidata에만 있으면 들어가고, 둘 다 없으면 빠진다', async () => {
    const f = fake({
      mb: {
        [A(1)]: { name: 'MB', channel: 'a' },
        [A(2)]: { name: 'WD' },
        [A(3)]: { name: 'None' },
      },
      wd: { [A(2)]: 'b' },
    });
    const r = await resolveArtists(f.get, [
      { mbid: A(1), name: 'x' },
      { mbid: A(2), name: 'x' },
      { mbid: A(3), name: 'x' },
    ]);
    expect(r.resolved).toEqual([
      { mbid: A(1), name: 'MB', hasChannel: true },
      { mbid: A(2), name: 'WD', hasChannel: true },
      { mbid: A(3), name: 'None', hasChannel: false },
    ]);
    // Wikidata는 MusicBrainz에서 못 찾은 아티스트만 묻는다
    const wdUrl = f.urls.find((u) => u.includes('wikidata'));
    expect(wdUrl).toContain(A(2));
    expect(wdUrl).not.toContain(A(1));
    const built = buildList({ ko: [], global: r.resolved, globalTarget: 10 });
    expect(built.artists.map((a) => a.name)).toEqual(['MB', 'WD']);
    expect(built.dropped).toEqual([{ name: 'None', group: 'global', reason: 'noChannel' }]);
  });

  it('합쳐진 옛 ID는 응답의 새 ID로 바꾸고 남긴다', async () => {
    const f = fake({ mb: { [A(1)]: { id: A(9), name: 'Merged', channel: 'a' } } });
    const r = await resolveArtists(f.get, [{ mbid: A(1), name: 'Old' }]);
    expect(r.resolved).toEqual([{ mbid: A(9), name: 'Merged', hasChannel: true }]);
    expect(r.renamed).toEqual([{ name: 'Merged', from: A(1), to: A(9) }]);
  });

  it('순위 위에서부터, 한국 목록과 겹친 아티스트는 요청 없이 자리만 두고, 목표에 닿으면 멈춘다', async () => {
    const mb: Record<string, { name: string; channel?: string }> = {};
    for (let n = 1; n <= 8; n++) mb[A(n)] = { name: `G${n}`, ...(n === 3 ? {} : { channel: 'a' }) };
    const f = fake({ mb });
    const top = Array.from({ length: 8 }, (_, i) => ({ mbid: A(i + 1), name: `G${i + 1}` }));
    const koIds = new Set([A(2)]);
    const r = await selectGlobalCandidates(f.get, top, koIds, 3, 2);
    // 2명씩: [1,2] → 확인 1명, [3,4] → 2명, [5,6] → 4명 ≥ 3이라 멈춤. 7·8은 요청하지 않는다
    expect(r.candidates.map((a) => a.mbid)).toEqual([A(1), A(2), A(3), A(4), A(5), A(6)]);
    expect(f.urls.some((u) => u.includes(A(2)))).toBe(false);
    expect(f.urls.some((u) => u.includes(A(7)))).toBe(false);
    const built = buildList({
      ko: [{ mbid: A(2), name: 'K', hasChannel: true }],
      global: r.candidates,
      globalTarget: 3,
    });
    expect(built.artists.map((a) => a.mbid)).toEqual([A(2), A(1), A(4), A(5)]);
    expect(built.dropped).toEqual([
      { name: 'G2', group: 'global', reason: 'duplicate' },
      { name: 'G3', group: 'global', reason: 'noChannel' },
    ]);
  });
});
