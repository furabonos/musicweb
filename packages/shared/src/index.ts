/** 지원하는 화면 언어. 기본은 영어(D-013). */
export const SUPPORTED_LOCALES = ['en', 'ko'] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'en';

/** 저장된 값이 지원 언어면 그대로, 아니면 기본 언어를 돌려준다. */
export function resolveLocale(value: string | null | undefined): Locale {
  return SUPPORTED_LOCALES.find((l) => l === value) ?? DEFAULT_LOCALE;
}

/**
 * 지금 약관·개인정보 처리방침의 판(시행일, SPEC 4.12, T25). 문서 내용을 바꾸면 이 값을 바꾼다.
 * 서버는 이 판에 동의한 사용자만 만들기를 허락하고(D-060), 화면은 판이 바뀌면 다시 동의를 받는다.
 */
export const TERMS_VERSION = '2026-12-01';

export * from './matching/index.js';
export * from './musicService.js';
export * from './youtubeLink.js';
export * from './seoulDay.js';
export * from './youtubeUrl.js';
