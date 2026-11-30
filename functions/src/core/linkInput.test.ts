import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { VideoDetail } from '../adapters/youtube-read.js';
import {
  isMusicCategory,
  isPlayable,
  linkCheckDoc,
  lowInfoSongId,
  prefillNames,
} from './linkInput.js';

/** YouTube 주소로 기준 곡 넣기 (SPEC 4.4, T36, D-041) */
const NOW = new Date('2026-11-30T03:00:00Z');
const v = (over: Partial<VideoDetail> = {}): VideoDetail => ({
  videoId: 'dQw4w9WgXcQ',
  title: 'Central Cee - Doja (Official Video)',
  channelId: 'UCfake00000000000000000',
  channelTitle: 'Central Cee',
  description: 'Stream now! #tags https://link.example',
  durationSec: 200,
  publishedAt: '2024-01-01T00:00:00Z',
  embeddable: true,
  madeForKids: false,
  privacyStatus: 'public',
  categoryId: '10',
  ...over,
});

describe('isPlayable — 사이트에서 틀 수 있을 때만(분류는 따로)', () => {
  it('공개·퍼가기 가능이면 통과, 분류가 음악이 아니어도(분류는 이름으로 못 찾을 때만 본다)', () => {
    expect(isPlayable(v())).toBe(true);
    expect(isPlayable(v({ categoryId: '22' }))).toBe(true);
  });
  it.each([
    ['비공개', { privacyStatus: 'private' }],
    ['일부 공개(재확인 작업이 public만 살림)', { privacyStatus: 'unlisted' }],
    ['퍼가기 불가', { embeddable: false }],
  ])('%s → 멈춤', (_n, over) => {
    expect(isPlayable(v(over as Partial<VideoDetail>))).toBe(false);
  });
  it('영상이 없으면(삭제됨) 멈춤', () => {
    expect(isPlayable(undefined)).toBe(false);
  });
  it('분류가 음악인지는 YouTube가 준 값 "10"만', () => {
    expect(isMusicCategory(v())).toBe(true);
    expect(isMusicCategory(v({ categoryId: '22' }))).toBe(false);
    const noCategory = v();
    delete noCategory.categoryId;
    expect(isMusicCategory(noCategory)).toBe(false);
  });
});

describe('prefillNames — 확인 창에 미리 채울 이름', () => {
  it.each([
    ['Central Cee - Doja (Official Video)', 'Central Cee', 'Central Cee', 'Doja'],
    ['IU – Love wins all [MV]', '1theK', 'IU', 'Love wins all'],
    ['Doja', 'Central Cee - Topic', 'Central Cee', 'Doja'],
    ['Karma Police | Official Audio', 'RadioheadVEVO', 'Radiohead', 'Karma Police'],
  ])('%s / %s → %s, %s', (title, channelTitle, artist, song) => {
    expect(prefillNames({ title, channelTitle })).toEqual({ artist, title: song });
  });
});

describe('linkCheckDoc — 저장하는 확인 기록', () => {
  it('설명·태그·분류 값은 남기지 않고, 하루 뒤 정리 시각을 둔다', () => {
    const doc = linkCheckDoc(v(), NOW);
    expect(doc).toMatchObject({
      ok: true,
      music: true,
      ytTitle: 'Central Cee - Doja (Official Video)',
    });
    expect(linkCheckDoc(v({ categoryId: '22' }), NOW)).toMatchObject({ ok: true, music: false });
    expect(JSON.stringify(doc)).not.toContain('Stream now');
    expect(Object.keys(doc)).not.toContain('description');
    expect(Object.keys(doc)).not.toContain('tags');
    expect((doc.expiresAt.toMillis() - NOW.getTime()) / 3_600_000).toBe(24);
  });
  it('틀 수 없는 영상이면 YouTube 값 없이 결과만', () => {
    const doc = linkCheckDoc(v({ embeddable: false }), NOW);
    expect(Object.keys(doc).sort()).toEqual(['checkedAt', 'expiresAt', 'ok']);
    expect(doc.ok).toBe(false);
  });
});

describe('그 밖의 규칙', () => {
  it('정보가 적은 곡 ID는 영상마다 고정이고 영상 ID가 드러나지 않는다', () => {
    const id = lowInfoSongId('dQw4w9WgXcQ');
    expect(id).toBe(lowInfoSongId('dQw4w9WgXcQ'));
    expect(id).not.toBe(lowInfoSongId('aaaaaaaaaaa'));
    expect(id).toMatch(/^li-[0-9a-f]{24}$/);
    expect(id).not.toContain('dQw4w9WgXcQ');
  });
  it('AI를 쓰지 않는다: 이 모듈은 AI 연결을 가져오지 않는다 (LLM 호출 0건)', () => {
    const src = readFileSync(new URL('./linkInput.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/adapters\/llm|\bLlm\b|structured\(/);
  });
});
