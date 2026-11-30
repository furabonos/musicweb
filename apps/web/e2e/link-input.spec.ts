import { expect, test } from '@playwright/test';
import { resetCatalog, signIn } from './helpers';

/** YouTube 주소로 기준 곡 (SPEC 4.4, T36): 주소 입력 → 확인 → 재생목록, 음악 아닌 영상 안내 (가짜 YouTube, D-031) */
test.beforeEach(async () => {
  await resetCatalog();
});

async function paste(page: import('@playwright/test').Page, url: string) {
  await page.getByLabel('Describe the music you want').fill(url);
  await page.getByRole('button', { name: 'Make it' }).click();
}

test('주소 → 확인 창(YouTube 출처, 미리 채운 이름) → 확인 → 재생목록', async ({ page }) => {
  await page.goto('/');
  await signIn(page, 'linker@example.com');
  await paste(page, 'https://www.youtube.com/watch?v=fakeMusic01&t=10s');
  const form = page.getByTestId('link-confirm');
  await expect(form).toContainText('YouTube video: Central Cee - Doja (Official Video)');
  await expect(form.getByLabel('Artist')).toHaveValue('Central Cee');
  await expect(form.getByLabel('Song')).toHaveValue('Doja');
  await form.getByRole('button', { name: 'Make a set from this song' }).click();
  await expect(page.getByRole('heading', { name: 'Your set' })).toBeVisible();
  await expect(page.locator('ol.songs > li')).toHaveCount(10);
  await expect(page.getByText('Based on Doja · Central Cee')).toBeVisible();
});

test('음악 영상이 아니면 안내하고 만들지 않는다', async ({ page }) => {
  await page.goto('/');
  await signIn(page, 'linker2@example.com');
  await paste(page, 'https://youtu.be/fakeVlog001');
  await expect(page.getByTestId('link-note')).toContainText("isn't a music video");
  await expect(page.getByTestId('link-confirm')).toHaveCount(0);
  await expect(page.locator('ol.songs > li')).toHaveCount(0);
});
