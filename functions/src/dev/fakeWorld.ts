import { SourceUnavailableError } from '../adapters/music-http.js';
import type { VideoDetail } from '../adapters/youtube-read.js';
import { compareKey } from '@musicweb/shared';
import { DEMO_SEED, DEMO_SIMILAR, DEMO_SONGS } from '@musicweb/shared/demo';
import type { Llm, LlmBudget, StructuredRequest } from '../adapters/llm.js';
import type { RecommendPorts } from '../core/recommend.js';

/**
 * 에뮬레이터 전용 가짜 외부 서비스 (T14, D-031). config/runtimeEnv.ts의 fakeExternalEnabled()가 켜졌을 때만 쓴다.
 * 실제 AI·MusicBrainz·ListenBrainz·YouTube를 부르지 않고, 가짜 곡 목록(packages/shared/src/demo)으로 답한다.
 * - 요청 해석: 문장에 가짜 곡 목록의 곡 제목이 있으면 그 곡을 기준 곡으로. 숫자는 곡 수, live/cover/remix 단어는 포함 조건.
 * - 곡 고르기: 후보를 순서대로, 이유는 화면 언어(en/ko)로. 화면 언어가 AI까지 전달되는지 e2e가 이 글로 확인한다.
 */

export const FAKE_REASON = {
  en: (title: string) => `Demo pick: people who play ${title} also play this.`,
  ko: (title: string) => `데모 선택: ${title}을(를) 듣는 사람들이 함께 듣는 곡입니다.`,
};

function fakeParse(input: Record<string, unknown>) {
  const text = typeof input.request === 'string' ? input.request : '';
  const key = compareKey(text);
  const found = [...DEMO_SONGS]
    .sort((a, b) => b.title.length - a.title.length)
    .find((s) => ` ${key} `.includes(` ${compareKey(s.title)} `));
  const year = /\b(19|20)\d\ds?\b|\b\d0s\b|년대/i.test(text);
  const count = /\b(\d{1,2})\b/.exec(text.replace(/\b(19|20)\d\ds?\b/g, ''));
  const unsupported: string[] = [];
  if (year) unsupported.push('year');
  if (/\b(slow|chill|sad|happy|mood)\b|느린|신나는|잔잔/i.test(text)) unsupported.push('mood');
  // 가짜 곡 목록에 없는 이름도 "like 제목 by 아티스트" 모양이면 읽는다(곡을 못 찾는 흐름·이름 검색 T37 시험용)
  const named = /\blike\s+(.+?)\s+by\s+(.+?)\s*$/i.exec(text);
  return {
    seed: found
      ? { artist: found.artist, title: found.title }
      : named?.[1] && named[2]
        ? { artist: named[2], title: named[1] }
        : null,
    count: count ? Number(count[1]) : null,
    include: {
      live: /\blive\b|라이브/i.test(text),
      cover: /\bcovers?\b|커버/i.test(text),
      remix: /\bremix(es)?\b|리믹스/i.test(text),
    },
    unsupported,
  };
}

function fakePick(input: Record<string, unknown>) {
  const count = typeof input.count === 'number' ? input.count : 10;
  const locale = input.locale === 'ko' ? 'ko' : 'en';
  const seed = input.seed as { title?: string } | undefined;
  const candidates = Array.isArray(input.candidates) ? (input.candidates as { id: string }[]) : [];
  return {
    picks: candidates
      .slice(0, count)
      .map((c) => ({ id: c.id, reason: FAKE_REASON[locale](seed?.title ?? '') })),
  };
}

/**
 * budget을 주면 진짜 AI처럼 호출마다 비용 상한을 거친다(1 microUSD 예약, 실제 비용 0).
 * 에뮬레이터에서 AI 비용 상한을 0으로 두면 절약 모드로 바뀌는 흐름을 확인할 수 있다(T22b).
 */
export function fakeLlm(budget?: LlmBudget): Llm {
  const answer = (req: StructuredRequest) => {
    switch (req.op) {
      case 'llm.parseRequest':
        return fakeParse(req.input);
      case 'llm.pick':
        return fakePick(req.input);
      case 'llm.candidates':
        return { songs: [] };
      case 'llm.judgeLink':
        return { choice: null };
      case 'llm.explain': {
        // 가짜 설명: 받은 곡마다 화면 언어로 한 줄
        const songs = (req.input.songs ?? []) as { id: string; title: string }[];
        const ko = req.input.locale === 'ko';
        return {
          reasons: songs.map((s) => ({
            id: s.id,
            reason: ko
              ? `데모 설명: ${s.title}의 분위기가 이어집니다.`
              : `Demo detail: ${s.title} keeps the same mood going.`,
          })),
        };
      }
    }
  };
  return {
    async structured(req: StructuredRequest) {
      if (budget) return budget.run(1, async () => ({ result: answer(req), costMicroUsd: 0 }));
      return answer(req);
    },
  };
}

/**
 * 주소로 기준 곡 넣기(T36) 시험용 가짜 영상. 곡 목록에 이름이 있는 음악 영상, 어디에도 없는 음악 영상, 음악이 아닌 영상.
 */
export const FAKE_LINK_VIDEOS: Record<string, VideoDetail> = Object.fromEntries(
  (
    [
      ['fakeMusic01', 'Central Cee - Doja (Official Video)', 'Central Cee', '10'],
      ['fakeMusic02', 'Nobody Known - Mystery Song (Official Audio)', 'Nobody Known', '10'],
      ['fakeMusic03', 'Real Artist - Real Song (Official Audio)', 'Real Artist', '10'],
      ['fakeVlog001', 'My weekend vlog', 'Some Vlogger', '22'],
      // 분류를 "인물/블로그"로 올린 음악 영상(실제로 흔함): 이름으로 찾으면 받는다
      ['fakeCat2201', 'Central Cee - Doja', 'Some Uploader', '22'],
      // 다른 사이트에서 재생이 막힌 영상
      ['fakeNoEmbed', 'Central Cee - Doja (Official Video)', 'Central Cee', '10'],
      ['fakeReact01', 'Nobody Known - Mystery Song (Reaction)', 'Some Reactor', '10'],
      // 음악 정보에 없는 곡이 가짜 곡 목록과 같은 채널에 올라옴(T38: 같은 채널의 곡으로 추천)
      ['fakeOnDemo1', 'Unknown Producer - Beat Tape (Official Audio)', 'Demo Uploads', '10'],
      // 이름 검색(T37) 결과: "Unlisted Singer"를 찾으면 나온다. fakeSrchNoE는 재생 불가
      ['fakeSrch001', 'Unlisted Singer - Hidden Track (Official Audio)', 'Demo Uploads', '10'],
      ['fakeSrch002', 'Unlisted Singer - Hidden Track (Live)', 'Demo Uploads', '10'],
      ['fakeSrch003', 'Hidden Track (Lyrics) - Unlisted Singer', 'Lyric Fan', '10'],
      ['fakeSrch004', 'Unlisted Singer - Hidden Track (Cover)', 'Cover Kid', '10'],
      ['fakeSrchNoE', 'Unlisted Singer - Hidden Track', 'Blocked Uploader', '10'],
      ['fakeSrch005', 'Unlisted Singer - Hidden Track (sped up)', 'Edits', '10'],
    ] as const
  ).map(([videoId, title, channelTitle, categoryId]) => [
    videoId,
    {
      videoId,
      title,
      channelId:
        videoId === 'fakeOnDemo1' || videoId === 'fakeSrch001'
          ? 'UCdemo0000000000000000'
          : 'UCfake00000000000000000',
      channelTitle,
      // 저장·AI 전달 금지 확인용(T36): 이 글이 어디에도 남으면 안 된다
      description: 'FAKE-DESCRIPTION-DO-NOT-STORE #faketag',
      durationSec: 200,
      publishedAt: '2024-01-01T00:00:00Z',
      embeddable: videoId !== 'fakeNoEmbed' && videoId !== 'fakeSrchNoE',
      madeForKids: false,
      privacyStatus: 'public',
      categoryId,
    },
  ]),
);

export const FAKE_FOUND_MBID = 'f0000000-0000-4000-8000-000000000003';

/**
 * 가짜 YouTube 검색. 이름 검색(T37): "Unlisted Singer"면 결과 6개(상위 5개만 쓰므로 6번째 재생 불가 영상은 안 보임),
 * 그 밖은 없음(후보 연결 검색도 이것을 쓴다)
 */
export function fakeSearch(query: string): string[] {
  return /unlisted singer|hidden track/i.test(query)
    ? ['fakeSrch001', 'fakeSrch002', 'fakeSrch003', 'fakeSrch004', 'fakeSrch005', 'fakeSrchNoE']
    : [];
}

/** 가짜 음악 데이터·YouTube. 기준 곡의 비슷한 곡 = 가짜 곡 목록의 나머지. */
export function fakeMusicAndYt(): Pick<RecommendPorts, 'music' | 'yt'> {
  return {
    music: {
      lbSearch: async () => [],
      // 주소로 넣기(T36): 이 이름만 MusicBrainz에서 "찾는다"
      mbSearch: async (artist, title) => {
        // 음악 정보 서버 장애 흉내(D-069)
        if (compareKey(artist) === 'outage artist')
          throw new SourceUnavailableError('musicbrainz', null);
        return compareKey(artist) === 'real artist' && compareKey(title) === 'real song'
          ? [
              {
                mbid: FAKE_FOUND_MBID,
                title: 'Real Song',
                artist: 'Real Artist',
                artistMbid: null,
                firstReleaseYear: 2020,
                score: 100,
                disambiguation: null,
                lengthMs: null,
              },
            ]
          : [];
      },
      similarRecordings: async (mbid) =>
        mbid === DEMO_SEED.mbid
          ? DEMO_SIMILAR.map((s, i) => ({
              mbid: s.mbid,
              title: s.title,
              artist: s.artist,
              releaseName: null,
              score: DEMO_SIMILAR.length - i,
            }))
          : [],
      similarArtists: async () => [],
      getRecording: async () => null,
      works: async () => new Map(),
    },
    yt: {
      videos: async (ids) =>
        ids.flatMap((id) => (FAKE_LINK_VIDEOS[id] ? [FAKE_LINK_VIDEOS[id]] : [])),
      search: async (q) => fakeSearch(q),
    },
  };
}
