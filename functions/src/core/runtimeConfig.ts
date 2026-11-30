import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';

/**
 * config/runtime 문서: 긴급 정지 스위치와 한도 (SPEC 4.11, 6.3).
 * - 매 요청마다 새로 읽는다(캐시 없음) → 관리자가 바꾸면 다음 요청부터 바로 적용.
 * - killSwitches 값은 "켜짐(동작)"이면 true, 정지면 false.
 * - 문서가 없으면 기본값, 문서가 깨졌거나 모르는 필드가 있으면 예외 → 호출 쪽은 거부한다(막는 쪽으로 실패).
 */
export const SERVICE_COUNTERS = [
  'ytUnits',
  // 사용자 요청의 검색: 기준 곡 찾기(이름 검색, T37)와 후보 연결 찾기를 따로 센다(D-041, SPEC 6.3)
  'ytSearchSeed',
  'ytSearchCandidate',
  'ytSearchJob',
  'aiCostMicroUsd',
  'exports',
  'autoIssues',
  'autoFixes',
  'musicDataCalls',
  'linkChecks',
  'githubCalls',
  'prewarmAiMicroUsd',
] as const;
export const USER_COUNTERS = ['playlists', 'searches', 'exports', 'explains', 'links'] as const;
export const FEATURES = ['create', 'ingest', 'autoIssue'] as const;

export type ServiceCounter = (typeof SERVICE_COUNTERS)[number];
export type UserCounter = (typeof USER_COUNTERS)[number];
export type Feature = (typeof FEATURES)[number];

/** "YouTube에서 열기" 방식(D-006, T16). 링크가 깨지면 linkHealth 작업이 fallback(곡별 링크)으로 바꾼다. */
export const OPEN_LINK_MODES = ['direct', 'fallback'] as const;
export type OpenLinkMode = (typeof OPEN_LINK_MODES)[number];

/** 추천 방식: AI가 후보 안에서 고르기(기본, T31 측정 D-052) 또는 미리 계산한 값으로 고르기(D-040) */
export const RECOMMEND_MODES = ['precomputed', 'ai'] as const;
export type RecommendMode = (typeof RECOMMEND_MODES)[number];

export interface RuntimeConfig {
  recommendMode: RecommendMode;
  killSwitches: Record<Feature, boolean>;
  youtubeOpenLink: OpenLinkMode;
  limits: { service: Record<ServiceCounter, number>; user: Record<UserCounter, number> };
}

/** YouTube Data API 기본 할당 (RESEARCH 1). 앱 상한은 이 값을 넘을 수 없다. */
export const YOUTUBE_DAILY_UNITS = 10_000;
export const YOUTUBE_DAILY_SEARCHES = 100;

export const DEFAULT_RUNTIME: RuntimeConfig = {
  // T31 측정(D-052): AI 0.99 vs 미리 계산 0.85 → AI가 기본. 키가 없거나 절약 모드면 미리 계산으로 돈다
  recommendMode: 'ai',
  killSwitches: { create: true, ingest: true, autoIssue: true },
  youtubeOpenLink: 'direct',
  limits: {
    service: {
      ytUnits: 9_000,
      ytSearchSeed: 50,
      ytSearchCandidate: 30,
      ytSearchJob: 20,
      aiCostMicroUsd: 3_000_000, // $3. 평소에 닿는 한도가 아니라 폭주 방지용. 넘으면 절약 모드(D-039)
      exports: 5,
      autoIssues: 5,
      autoFixes: 3, // 자동 수정(Claude Code Action) 실행. 실제 차감은 T20에서 연결
      musicDataCalls: 20_000, // 음악 데이터 요청(무료). 도는 코드가 폭주하지 않게 막는 상한 (D-024)
      linkChecks: 5, // "YouTube에서 열기" 링크 동작 확인(헤더만, D-006). 하루 1회 + 수동 재실행 여유 (T16)
      githubCalls: 50, // GitHub API 요청(자동 이슈 생성·조회·댓글, T19. 이후 GitHub 수치 T21). 도는 코드가 폭주하지 않게
      prewarmAiMicroUsd: 300_000, // $0.30. 밤 재생목록 미리 만들기의 AI 몫(aiCostMicroUsd 안에서 같이 예약, T44, D-056)
    },
    // explains: "자세한 이유" 버튼(AI 설명, T34)
    // links: YouTube 주소로 기준 곡 넣기(T36, SPEC 6.3)
    user: { playlists: 10, searches: 3, exports: 1, explains: 10, links: 5 },
  },
};

const count = z.number().int().nonnegative();
const partialRecord = <K extends string>(keys: readonly K[], value: z.ZodType) =>
  z.strictObject(
    Object.fromEntries(keys.map((k) => [k, value.optional()])) as Record<
      K,
      z.ZodOptional<z.ZodType>
    >,
  );

/** 한도 일부 (문서의 limits, 관리자 setLimits 입력). 모르는 카운터는 거부. */
export const limitsPatchSchema = z.strictObject({
  service: partialRecord(SERVICE_COUNTERS, count).optional(),
  user: partialRecord(USER_COUNTERS, count).optional(),
});
export type LimitsPatch = {
  service?: Partial<Record<ServiceCounter, number>>;
  user?: Partial<Record<UserCounter, number>>;
};

/** 절약 모드 (SPEC 3.4, T22b). 서버가 자동으로 쓴다(core/savingMode.ts). 관리자 함수로는 쓰지 못한다 */
export const savingModeSchema = z.strictObject({
  active: z.boolean(),
  /** 켜진 날(태평양). 날이 바뀌면 꺼진 것으로 본다 */
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  since: z.unknown(),
  reason: z.enum(['ai_limit']),
  /** 켜질 때의 AI 비용 상한. 관리자가 올리면 꺼진다 */
  limitAtStart: z.number().int().nonnegative(),
});
export type SavingModeDoc = z.infer<typeof savingModeSchema>;

/**
 * T37 전 이름. 저장된 설정 문서에 남아 있을 수 있어 읽기만 받는다(모르는 필드면 설정 전체를 거부하므로).
 * 새 이름이 없으면 기준 곡 50 : 후보 30 비율로 나눈다. 관리자 입력(limitsPatchSchema)은 새 이름만 받는다
 */
const LEGACY_SEARCH_USER = 'ytSearchUser';
const docLimitsSchema = z.strictObject({
  service: partialRecord([...SERVICE_COUNTERS, LEGACY_SEARCH_USER], count).optional(),
  user: partialRecord(USER_COUNTERS, count).optional(),
});

/**
 * 옛 ytSearchUser 한도를 새 두 몫으로 나눈다. 새 이름이 있으면 그 값을 쓰고, 빠진 쪽만 나눈 값으로 채운다
 * (관리자가 한쪽만 고쳐도 다른 쪽이 기본값으로 바뀌지 않게, 리뷰 반영)
 */
export function splitLegacySearch(
  service: Partial<Record<ServiceCounter | typeof LEGACY_SEARCH_USER, number>> | undefined,
): Partial<Record<ServiceCounter, number>> | undefined {
  if (!service) return service;
  const { [LEGACY_SEARCH_USER]: legacy, ...rest } = service;
  if (legacy === undefined) return rest;
  const seed = Math.round((legacy * 5) / 8);
  return {
    ...rest,
    ytSearchSeed: rest.ytSearchSeed ?? seed,
    ytSearchCandidate: rest.ytSearchCandidate ?? legacy - seed,
  };
}

const docSchema = z.strictObject({
  killSwitches: partialRecord(FEATURES, z.boolean()).optional(),
  youtubeOpenLink: z.enum(OPEN_LINK_MODES).optional(),
  limits: docLimitsSchema.optional(),
  savingMode: savingModeSchema.optional(),
  recommendMode: z.enum(RECOMMEND_MODES).optional(),
});

export class RuntimeConfigError extends Error {
  override name = 'RuntimeConfigError';
}

export function parseRuntimeConfig(doc: unknown): RuntimeConfig {
  if (doc === undefined) return structuredClone(DEFAULT_RUNTIME);
  const parsed = docSchema.safeParse(doc);
  if (!parsed.success) {
    throw new RuntimeConfigError(
      `config/runtime 형식이 잘못됐습니다: ${parsed.error.issues.map((i) => i.path.join('.') || '(문서)').join(', ')}`,
    );
  }
  const d = parsed.data as {
    recommendMode?: RecommendMode;
    killSwitches?: Partial<Record<Feature, boolean>>;
    youtubeOpenLink?: OpenLinkMode;
    limits?: {
      service?: Partial<Record<ServiceCounter | typeof LEGACY_SEARCH_USER, number>>;
      user?: Partial<Record<UserCounter, number>>;
    };
  };
  const cfg: RuntimeConfig = {
    recommendMode: d.recommendMode ?? DEFAULT_RUNTIME.recommendMode,
    killSwitches: { ...DEFAULT_RUNTIME.killSwitches, ...d.killSwitches },
    youtubeOpenLink: d.youtubeOpenLink ?? DEFAULT_RUNTIME.youtubeOpenLink,
    limits: {
      service: { ...DEFAULT_RUNTIME.limits.service, ...splitLegacySearch(d.limits?.service) },
      user: { ...DEFAULT_RUNTIME.limits.user, ...d.limits?.user },
    },
  };
  const s = cfg.limits.service;
  if (s.ytUnits > YOUTUBE_DAILY_UNITS) {
    throw new RuntimeConfigError(
      `limits.service.ytUnits는 YouTube 기본 할당 ${YOUTUBE_DAILY_UNITS}을 넘을 수 없습니다.`,
    );
  }
  if (s.ytSearchSeed + s.ytSearchCandidate + s.ytSearchJob > YOUTUBE_DAILY_SEARCHES) {
    throw new RuntimeConfigError(
      `ytSearchSeed + ytSearchCandidate + ytSearchJob은 YouTube 검색 한도 ${YOUTUBE_DAILY_SEARCHES}을 넘을 수 없습니다.`,
    );
  }
  return cfg;
}

export const RUNTIME_DOC = 'config/runtime';

export async function readRuntimeConfig(db: Firestore): Promise<RuntimeConfig> {
  const snap = await db.doc(RUNTIME_DOC).get();
  return parseRuntimeConfig(snap.exists ? snap.data() : undefined);
}

export class KillSwitchError extends Error {
  override name = 'KillSwitchError';
  constructor(readonly feature: Feature) {
    super(`관리자가 '${feature}' 기능을 정지했습니다.`);
  }
}

/** 기능이 정지 상태면 KillSwitchError. 설정이 깨져 있으면 RuntimeConfigError(= 정지로 취급). */
export async function assertEnabled(db: Firestore, feature: Feature): Promise<void> {
  const cfg = await readRuntimeConfig(db);
  if (!cfg.killSwitches[feature]) throw new KillSwitchError(feature);
}

/**
 * 이번 요청의 추천 방식 (D-052). 설정이 ai여도 AI를 지금 쓸 수 없으면(키 없음·절약 모드) 미리 계산한 방식으로 처음부터 돈다
 * (AI 방식의 "대체"가 아니므로 요청마다 대체 기록을 남기지 않고, 저장된 결과는 미리 계산 결과로 쓴다).
 * 곡 고르기도 같다(해석 단계만 없다).
 */
export function effectiveRecommendMode(
  configured: RecommendMode,
  aiMode: 'on' | 'saving' | 'no_key',
): RecommendMode {
  return configured === 'ai' && aiMode === 'on' ? 'ai' : 'precomputed';
}
