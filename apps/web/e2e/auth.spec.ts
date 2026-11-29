import { expect, test } from '@playwright/test';
import { setRuntime } from '../../../tools/seed-emulator.ts';
import { ask, resetCatalog, signIn } from './helpers';

/** 로그인과 사용자별 한도 (SPEC 4.7, T24). 관리자가 아닌 Google 계정으로 만든다(D-015 해제) */
const USER = 'listener@example.com';
const REQUEST = '10 songs like Doja by Central Cee';

test.beforeEach(resetCatalog);

test('로그아웃 상태에서 만들기 → 로그인 안내, 로그인 후 만들기, 10초 안 다시 누르면 기다리라는 안내', async ({
  page,
}) => {
  await setRuntime({ userPlaylists: 2 });
  await page.goto('/');
  await page.getByLabel('Describe the music you want').fill(REQUEST);
  await page.getByRole('button', { name: 'Make it' }).click();
  await expect(page.getByRole('alert')).toHaveText('Sign in to build a playlist.');
  await expect(page.getByRole('link', { name: 'My sets' })).toHaveCount(0);

  await signIn(page, USER);
  await expect(page.getByTestId('limits-left')).toHaveText(/^2 of 2 sets left today · resets at /);
  await ask(page, REQUEST, 'Make it', 'Describe the music you want');
  await expect(page.locator('ol.songs > li')).toHaveCount(10);
  await expect(page.getByTestId('limits-left')).toHaveText(/^1 of 2 sets left today/);

  await page.getByRole('button', { name: 'Make it' }).click();
  await expect(page.getByRole('alert')).toHaveText(
    'One set every 10 seconds, please. Try again in a moment.',
  );
  await expect(page.getByTestId('limits-left')).toHaveText(/^1 of 2 sets left today/);

  // 내 재생목록에 방금 만든 것이 있다
  await page.getByRole('link', { name: 'My sets' }).click();
  await expect(page.getByTestId('me-left')).toHaveText(/^1 of 2 sets left today/);
  await expect(page.getByText('Doja — Central Cee', { exact: false })).toBeVisible();
});

test('한도에 닿으면 초기화 시각과 함께 안내', async ({ page }) => {
  await setRuntime({ userPlaylists: 0 });
  await page.goto('/');
  await signIn(page, USER);
  await expect(page.getByTestId('limits-left')).toHaveText(/^0 of 0 sets left today/);
  await page.getByLabel('Describe the music you want').fill(REQUEST);
  await page.getByRole('button', { name: 'Make it' }).click();
  await expect(page.getByRole('alert')).toHaveText(
    /^You've reached today's limit\. It resets at .+\.$/,
  );
});

test('계정 삭제: 확인 → 지우고 로그아웃, 첫 화면으로', async ({ page }) => {
  await page.goto('/');
  await signIn(page, USER);
  await ask(page, REQUEST, 'Make it', 'Describe the music you want');
  await expect(page.locator('ol.songs > li')).toHaveCount(10);
  await page.getByRole('link', { name: 'My sets' }).click();
  await expect(page.locator('.me-playlists > li')).toHaveCount(1);
  await page.getByRole('button', { name: 'Delete my account' }).click();
  await page.getByRole('button', { name: 'Yes, delete everything' }).click();
  await expect(page.getByRole('button', { name: 'Sign in with Google' })).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('link', { name: 'My sets' })).toHaveCount(0);
});
