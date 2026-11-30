import type { Locale } from '@musicweb/shared';

/**
 * 화면이 쓰는 서버 기능. 운영은 firebaseApi.ts(Firebase callable), 화면 테스트는 가짜를 넣는다.
 * 서버 응답 형식은 functions/src/core/playlists.ts와 같다(화면은 서버 코드를 import하지 않으므로 여기 다시 적는다).
 */
export interface PlayableItem {
  songId: string;
  artist: string;
  title: string;
  reason: string | null;
  videoId: string | null;
  kind: string | null;
}

export type UnsupportedCode = 'year' | 'mood' | 'exclude_artist' | 'genre' | 'other';
export type CreateFailReason =
  | 'empty'
  | 'too_long'
  | 'no_output'
  | 'schema_invalid'
  | 'not_understood'
  | 'no_seed'
  | 'seed_not_found';

/** 기준 곡(T38: 정보가 적은 곡이면 이름이 비고 영상 제목·채널이 YouTube 출처로 온다) */
export interface SeedView {
  artist: string;
  title: string;
  lowInfo?: { videoTitle: string; channelTitle: string };
}

export type CreateResult =
  | {
      ok: true;
      id: string;
      seed: SeedView;
      items: PlayableItem[];
      shortfall: { requested: number; got: number } | null;
      unsupported: UnsupportedCode[];
      locale: Locale;
    }
  | {
      ok: false;
      reason: CreateFailReason;
      /** 곡을 못 찾았을 때 해석한 이름(이름 검색 T37에 씀) */
      seed?: { artist: string; title: string };
    };

/** 서버 거부. code는 callable 오류 코드, details는 서버가 준 이유(언어 문구는 화면이 고른다). */
export class ApiError extends Error {
  override name = 'ApiError';
  constructor(
    readonly code: string,
    readonly details: { reason?: string; scope?: string; counter?: string; resetAt?: string } = {},
  ) {
    super(code);
  }
}

export type OpenLinkMode = 'direct' | 'fallback';

/** 공유 재생목록(`/p/:id`). 검색 문장은 없다. */
export interface SharedPlaylist {
  id: string;
  title: string;
  seed: SeedView;
  items: PlayableItem[];
  locale: Locale;
  state: 'draft' | 'saved';
  openLink: OpenLinkMode;
}

/** 공개 현황판(`/status`, T21). 서버 `functions/src/api/status.ts`의 응답 모양 */
export interface StatusMetric {
  value: number | null;
  unit: 'rate' | 'count' | 'score' | 'hours' | 'minutes' | 'usd';
  /** 계산 방법(서버가 쓴 영어 고정 문장) */
  method: string;
}
export interface StatusRecentFix {
  number: number;
  url: string;
  state: string | null;
  ci: string | null;
  openedAt: string | null;
  reverted: boolean;
  rejectReason: string | null;
}
export interface StatusData {
  updatedAt: string | null;
  service: Record<string, StatusMetric>;
  catalog: Record<string, StatusMetric>;
  /** AI 비용 (T35). 옛 응답에는 없을 수 있다 */
  ai?: Record<string, StatusMetric>;
  /** 목록에 없는 곡 (T41). 옛 응답에는 없을 수 있다 */
  unlisted?: Record<string, StatusMetric>;
  github:
    | { unavailable: string }
    | {
        updatedAt: string | null;
        metrics: Record<string, StatusMetric>;
        rejectReasons: { reason: string; count: number }[];
        recent: StatusRecentFix[];
      }
    | null;
  opsLog: { at: string | null; kind: string | null; message: string | null; links: string[] }[];
}

export interface SiteStatCounts {
  visitors: number;
  playlists: number;
  signups: number;
}
/** 관리자 화면(`/admin`, T22). 서버 `admin-overview` 응답 모양 */
export interface AdminOverview {
  killSwitches: Record<'create' | 'ingest' | 'autoIssue', boolean>;
  savingMode: boolean;
  limits: { service: Record<string, number>; user: Record<string, number> };
  usage: { day: string; used: Record<string, number> };
  /** 관리자 통계(SPEC 4.11a, T48). 한국 시간 날짜 */
  stats: {
    today: SiteStatCounts & { day: string };
    month: SiteStatCounts & { month: string };
    days: (SiteStatCounts & { day: string })[];
  };
  jobs: { job: string; at: string | null; outcome: string; processed: number; failed: number }[];
  artists: {
    id: string;
    name: string;
    status: string;
    failCount: number;
    channelId: string | null;
    lastScannedAt: string | null;
  }[];
  testers: { uid: string; email: string | null }[];
  blocked: { uid: string; email: string | null }[];
}
export type AdminAction =
  | 'setKillSwitch'
  | 'setLimits'
  | 'addArtist'
  | 'addStarterArtists'
  | 'setArtistStatus'
  | 'setLinkStatus'
  | 'setUserBlocked'
  | 'setExportTester'
  | 'runJob';

/** 이름으로 YouTube 검색(T37). 서버 functions/src/core/seedSearch.ts와 같은 모양 */
export type SeedSearchResult =
  | { status: 'known'; songId: string }
  | { status: 'results'; items: { videoId: string; ytTitle: string; channelTitle: string }[] }
  | { status: 'none' }
  | { status: 'paste_link' };

/** YouTube 주소로 기준 곡 넣기(T36). 서버 `songs-checkLink` 응답 */
export type LinkCheck =
  | { status: 'known'; songId: string; lowInfo: boolean }
  | { status: 'not_music' }
  | {
      status: 'confirm';
      videoId: string;
      artist: string;
      title: string;
      ytTitle: string;
      channelTitle: string;
    };

/** 곡 고르기(T33) */
export interface SongSuggestion {
  songId: string;
  artist: string;
  title: string;
  releaseYear: number | null;
}
export interface PickInput {
  seedSongId: string;
  count: number;
  include: { live: boolean; cover: boolean; remix: boolean };
}

export interface SignedInUser {
  uid: string;
  /** 서버가 붙인 관리자 표시(D-022). 위쪽 메뉴에 관리자 링크를 보일지만 정한다(권한은 서버가 확인, T49) */
  admin?: boolean;
}

/** 내 정보 `/me` (T24). 서버 `account-me` 응답 모양 */
export interface MyAccount {
  playlists: {
    id: string;
    title: string;
    state: 'draft' | 'saved';
    songs: number;
    createdAt: string | null;
  }[];
  usage: { playlists: { used: number; limit: number } };
  resetAt: string;
  /** 지금 판의 약관에 동의했는지(T25) */
  consented: boolean;
}

export interface MusicwebApi {
  /** 로그인 상태가 바뀔 때마다 부른다. 돌려준 함수로 구독을 끊는다. */
  onUser(cb: (user: SignedInUser | null) => void): () => void;
  signIn(): Promise<void>;
  signOut(): Promise<void>;
  create(text: string, locale: Locale): Promise<CreateResult>;
  /** 곡 고르기로 만들기(해석 단계 없음, T33) */
  createFromSong(input: PickInput, locale: Locale): Promise<CreateResult>;
  /** 자세한 이유(AI, 누를 때만, T34): 곡 ID → 이유 */
  explain(id: string): Promise<Record<string, string>>;
  /** 곡 목록에서 이름 앞부분으로 찾기(최대 10개) */
  suggest(q: string): Promise<SongSuggestion[]>;
  update(
    id: string,
    action: 'remove' | 'replace',
    position: number,
  ): Promise<{ items: PlayableItem[] }>;
  save(id: string): Promise<{ id: string; state: 'saved' }>;
  /** 플레이어 오류 101·150(퍼가기 불가)을 기록한다(embed_blocked). 실패해도 재생은 계속. */
  reportEmbedBlocked(code: 101 | 150): Promise<void>;
  /** 재생목록 열기. 없거나 볼 수 없으면 ApiError('not-found') */
  getPlaylist(id: string): Promise<SharedPlaylist>;
  /** "YouTube에서 열기" 방식(D-006) */
  /** savingMode: 오늘 AI 비용 상한에 닿아 AI 없이 동작 중(SPEC 3.4) */
  siteConfig(): Promise<{ openLink: OpenLinkMode; savingMode?: boolean; noAi?: boolean }>;
  /** 방문 세기(관리자 통계, T48). last: 이 브라우저가 마지막으로 센 날짜. 센 날짜를 돌려준다 */
  visit(last: string | null): Promise<{ day: string; counted: boolean }>;
  /** YouTube 주소 확인(T36). 로그인·약관 동의 필요 */
  checkLink(videoId: string): Promise<LinkCheck>;
  /** 곡을 못 찾았을 때 이름으로 YouTube 검색(T37). 하루 검색 한도를 쓴다 */
  searchSeed(names: { artist: string; title: string }): Promise<SeedSearchResult>;
  /** 확인한 이름으로 곡 목록에 넣는다(T36). lowInfo면 정보가 적은 곡 */
  addFromLink(input: {
    videoId: string;
    artist: string;
    title: string;
  }): Promise<{ songId: string; lowInfo: boolean }>;
  /** 공개 현황판 수치와 운영 일지 (로그인 불필요) */
  status(): Promise<StatusData>;
  /** 내 재생목록·오늘 남은 만들기 횟수(T24). 로그인 필요 */
  me(): Promise<MyAccount>;
  /** 약관 동의(T25). 화면이 보여 준 판(TERMS_VERSION)을 보낸다 */
  consent(version: string): Promise<void>;
  /** 계정과 데이터 삭제(T24). 끝나면 로그인 계정도 없다 */
  deleteAccount(): Promise<void>;
  /** 관리자 화면 한눈에 보기. 관리자가 아니면 ApiError('permission-denied') */
  adminOverview(): Promise<AdminOverview>;
  /** 관리자 변경. 서버가 관리자 확인·감사 기록을 한다 */
  admin(action: AdminAction, data: Record<string, unknown>): Promise<unknown>;
}
