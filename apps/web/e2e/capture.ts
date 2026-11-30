import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { seoulDay } from '@musicweb/shared';
import { seedPlaylist, seedSiteStats, seedStatus } from '../../../tools/seed-emulator.ts';
import { useFakeYouTube } from './fakeYouTube';
import { ask, resetCatalog, signIn } from './helpers';

/**
 * 화면 캡처 (SPEC 4.9, T20, D-038): PR 본문의 수정 전후 캡처를 만든다. 검사가 아니라 사진 찍기다.
 * `pnpm capture`(에뮬레이터 + 가짜 데이터)로 실행하고, 파일 이름은 `.spec`이 아니라 보통 e2e에는 안 들어간다.
 * 저장 위치: CAPTURE_DIR(기본 저장소 루트의 .auto-fix/captures) / CAPTURE_LABEL(기본 after)
 */
const dir = join(
  resolve(process.env.CAPTURE_DIR ?? join(process.cwd(), '..', '..', '.auto-fix', 'captures')),
  process.env.CAPTURE_LABEL ?? 'after',
);
mkdirSync(dir, { recursive: true });
const shot = (page: import('@playwright/test').Page, name: string) =>
  page.screenshot({ path: join(dir, `${name}.png`), fullPage: true });

test.beforeEach(async ({ page }) => {
  await resetCatalog();
  await useFakeYouTube(page);
});

test('첫 화면', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByLabel('Describe the music you want')).toBeVisible();
  await shot(page, '01-home');
});

test('로그인 안 하고 곡 고르기에서 만들기', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('combobox', { name: 'Song or artist' }).fill('Doj');
  await page.getByRole('option', { name: /Doja/ }).click();
  await page.getByRole('button', { name: 'Make the set' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  // 화면 밖에 뜨는지 보려는 것이라 전체 페이지가 아니라 보이는 부분만 찍는다
  await page.screenshot({ path: join(dir, '01b-signin-notice.png') });
});

test('재생목록 결과', async ({ page }) => {
  await page.goto('/');
  await signIn(page);
  await ask(page, '10 songs like Doja by Central Cee', 'Make it', 'Describe the music you want');
  await expect(page.locator('ol.songs > li')).toHaveCount(10);
  await shot(page, '02-results');
});

test('공유 화면', async ({ page }) => {
  await seedPlaylist({ id: 'capture1', state: 'saved', songs: [1, 2, 3], privateText: 'capture' });
  await page.goto('/p/capture1');
  await expect(page.getByRole('heading', { name: 'Shared set' })).toBeVisible();
  await shot(page, '03-shared');
});

test('현황판', async ({ page }) => {
  const m = (value: number | null, unit: string, method: string) => ({ value, unit, method });
  await seedStatus({
    current: {
      updatedAt: new Date('2026-11-23T13:30:00Z'),
      service: {
        parseSuccessRate: m(
          0.9,
          'rate',
          'Requests understood divided by all requests in the last 24 hours.',
        ),
        madeUpSongsFiltered: m(
          3,
          'count',
          'Songs the AI suggested that were not in the candidate list.',
        ),
        officialLinkAccuracy: m(0.98, 'score', "Today's song-matching test score."),
        removedSongRate: m(null, 'rate', 'Songs removed divided by songs shown.'),
        recommendTestScore: m(1, 'score', 'Recommendation test, last measured 2026-11-22.'),
      },
      catalog: {
        playableSongs: m(1500, 'count', 'Songs with a playable official video.'),
        songsAdded: m(20, 'count', 'Change since the previous update.'),
        searchFreeRate: m(0.75, 'rate', 'Sets made without any YouTube search.'),
        ytUnitsLeft: m(7800, 'count', 'YouTube API units left today.'),
        ytUserSearchesLeft: m(75, 'count', 'Searches left for user requests.'),
        ytJobSearchesLeft: m(0, 'count', 'Searches left for nightly jobs.'),
      },
      github: { unavailable: 'no GitHub token' },
    },
    opsLog: [
      {
        at: new Date('2026-11-23T13:16:00Z'),
        kind: 'job',
        message: 'Nightly ingest finished: 120 videos checked.',
        links: [],
      },
    ],
  });
  await page.goto('/status');
  await expect(page.getByRole('heading', { name: 'Station status' })).toBeVisible();
  await shot(page, '04-status');
});

test('관리자 화면', async ({ page }) => {
  // 통계 그래프(T48)가 비지 않게 지난 30일 숫자를 넣는다(한국 날짜)
  const kst = (ms: number) => seoulDay(new Date(ms));
  const docs: Record<string, { visitors: number; playlists: number; signups: number }> = {};
  for (let i = 0; i < 30; i++) {
    const v = 20 + ((i * 37) % 60);
    docs[kst(Date.now() - (29 - i) * 86_400_000)] = {
      visitors: v,
      playlists: Math.round(v / 3),
      signups: i % 4,
    };
  }
  docs[kst(Date.now()).slice(0, 7)] = { visitors: 1234, playlists: 410, signups: 42 };
  await seedSiteStats(docs);
  await page.goto('/admin');
  await signIn(page);
  await expect(page.getByRole('heading', { name: '방송국 조정실' })).toBeVisible();
  await shot(page, '05-admin');
});

test('약관 동의 안내 (T25)', async ({ page }) => {
  await page.goto('/');
  await signIn(page, 'listener@example.com', { agree: false });
  await expect(page.getByTestId('consent')).toBeVisible();
  await page.screenshot({ path: join(dir, '06-consent.png') });
  await page.getByRole('button', { name: '한국어' }).click();
  await page.screenshot({ path: join(dir, '06b-consent-ko.png') });
});

test('약관 화면 (T25)', async ({ page }) => {
  await page.goto('/privacy');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await shot(page, '07-privacy');
  await page.getByRole('button', { name: '한국어' }).click();
  await page.goto('/terms');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('이용약관');
  await shot(page, '08-terms-ko');
});

test('곡 고르기: 목록에 없음 안내', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('combobox', { name: 'Song or artist' }).fill('Nobody Knows This');
  await expect(page.getByText(/^Not in our song list yet\./)).toBeVisible();
  await page.screenshot({ path: join(dir, '09-picker-nomatch.png') });
});

test('YouTube 주소 확인 창 (T36)', async ({ page }) => {
  await page.goto('/');
  await signIn(page, 'linker@example.com');
  await page.getByLabel('Describe the music you want').fill('https://youtu.be/fakeMusic01');
  await page.getByRole('button', { name: 'Make it' }).click();
  await expect(page.getByTestId('link-confirm')).toBeVisible();
  await shot(page, '10-link-confirm');
  await page.getByRole('button', { name: '한국어' }).click();
  await shot(page, '10b-link-confirm-ko');
});

test('곡을 못 찾으면 YouTube에서 찾아보기 결과 (T37)', async ({ page }) => {
  await page.goto('/');
  await signIn(page, 'searcher@example.com');
  await page
    .getByLabel('Describe the music you want')
    .fill('10 songs like Hidden Track by Unlisted Singer');
  await page.getByRole('button', { name: 'Make it' }).click();
  await page.getByRole('button', { name: 'Search YouTube' }).click();
  await expect(page.getByTestId('seed-search').getByRole('listitem')).toHaveCount(5);
  await shot(page, '11-seed-search');
});

test('정보가 적은 곡으로 만든 결과 (T38)', async ({ page }) => {
  await page.goto('/');
  await signIn(page, 'lowinfo@example.com');
  await page.getByLabel('Describe the music you want').fill('https://youtu.be/fakeOnDemo1');
  await page.getByRole('button', { name: 'Make it' }).click();
  await page.getByRole('button', { name: 'Make a set from this song' }).click();
  await expect(page.locator('ol.songs > li')).toHaveCount(10);
  await shot(page, '12-low-info-result');
  await page.getByRole('button', { name: '한국어' }).click();
  await shot(page, '12b-low-info-result-ko');
});
