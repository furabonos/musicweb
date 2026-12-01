import { expect, test } from '@playwright/test';
import { resetCatalog, signIn } from './helpers';

/** 곡 고르기 (SPEC 4.2, T33): 곡 검색 → 고르기 → 곡 수 15 → 라이브 버튼 → 15곡 표시 */
test.beforeEach(resetCatalog);

test('곡 검색 → 고르기 → 곡 수 15 → 라이브 → 15곡', async ({ page }) => {
  await page.goto('/');
  await signIn(page);
  await page.getByRole('combobox', { name: 'Song or artist' }).fill('Doj');
  await page.getByRole('option', { name: /Doja/ }).click();
  await expect(page.getByText('Doja — Central Cee')).toBeVisible();
  await page.getByRole('combobox', { name: 'Songs' }).selectOption('15');
  await page.getByRole('button', { name: 'Live', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Live', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.getByRole('button', { name: 'Make the set' }).click();
  await expect(page.locator('ol.songs > li')).toHaveCount(15, { timeout: 30_000 });
  await expect(page.getByText('Based on Doja · Central Cee')).toBeVisible();
});

test('로그인 안 했으면 만들기를 눌렀을 때 로그인 안내가 화면 안에 보인다', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('combobox', { name: 'Song or artist' }).fill('Doj');
  await page.getByRole('option', { name: /Doja/ }).click();
  await page.getByRole('button', { name: 'Make the set' }).click();
  const notice = page.getByRole('alert');
  await expect(notice).toHaveText('Sign in to build a playlist.');
  await expect(notice).toBeInViewport({ ratio: 1 });
});

test('곡 목록에 없는 이름이면 YouTube에서 찾아보기 → 결과에서 고르기 (D-068)', async ({ page }) => {
  await page.goto('/');
  await signIn(page, 'picker-search@example.com');
  await page.getByRole('combobox', { name: 'Song or artist' }).fill('Hidden Track');
  await expect(page.getByText(/^Not in our song list yet\./)).toBeVisible();
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await page.getByRole('button', { name: 'Search YouTube' }).click();
  const results = page.getByTestId('seed-search').getByRole('listitem');
  await expect(results).toHaveCount(5);
  await results.first().getByRole('button').click();
  await expect(page.getByTestId('link-confirm')).toBeVisible();
});
