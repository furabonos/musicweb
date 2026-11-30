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

test('약관 동의 전에는 만들 수 없고(요청도 안 감), 약관을 읽고 동의하면 만들 수 있다 (T25)', async ({
  page,
}) => {
  await page.goto('/');
  await signIn(page, USER, { agree: false });
  const banner = page.getByTestId('consent');
  await expect(banner).toBeVisible();
  let creates = 0;
  page.on('request', (r) => {
    if (r.url().includes('playlists-create')) creates += 1;
  });
  await page.getByLabel('Describe the music you want').fill(REQUEST);
  await page.getByRole('button', { name: 'Make it' }).click();
  // 아래 오류 대신 위쪽 동의 안내로 옮기고 "동의합니다"에 포커스(실제 브라우저에서 화면 안에 보인다)
  await expect(page.getByTestId('consent-agree')).toBeFocused();
  await expect(page.getByTestId('consent-agree')).toBeInViewport();
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(creates).toBe(0);

  // 안내의 링크로 약관을 읽어도 안내는 남는다
  await banner.getByRole('link', { name: 'Terms', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Terms of Service');
  await expect(banner).toBeVisible();
  await page.getByTestId('consent-agree').click();
  await expect(banner).toHaveCount(0);

  await page.locator('a.brand').click();
  await ask(page, REQUEST, 'Make it', 'Describe the music you want');
  await expect(page.locator('ol.songs > li')).toHaveCount(10);
  expect(creates).toBe(1);
});

for (const path of ['/', '/status', '/me', '/admin', '/p/nothing', '/privacy', '/terms']) {
  test(`${path} 하단에 개인정보 처리방침·이용약관 링크와 음악 데이터 출처 (T25)`, async ({
    page,
  }) => {
    await page.goto(path);
    const footer = page.getByRole('contentinfo');
    await expect(footer.getByRole('link', { name: 'Privacy' })).toHaveAttribute('href', '/privacy');
    await expect(footer.getByRole('link', { name: 'Terms' })).toHaveAttribute('href', '/terms');
    await expect(footer.getByRole('link', { name: 'Last.fm' })).toHaveAttribute(
      'href',
      'https://www.last.fm',
    );
    await expect(footer.getByRole('link', { name: 'ListenBrainz' })).toHaveAttribute(
      'href',
      'https://listenbrainz.org',
    );
  });
}

test('/privacy·/terms는 바로 열어도 보이고(새로고침), 한국어로 바뀐다 (T25)', async ({ page }) => {
  await page.goto('/privacy');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Privacy Policy');
  await expect(page.getByRole('link', { name: 'Google Privacy Policy' }).first()).toHaveAttribute(
    'href',
    'http://www.google.com/policies/privacy',
  );
  await page.getByRole('button', { name: '한국어' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('개인정보 처리방침');
  await page.goto('/terms');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('이용약관');
  await expect(page.getByRole('link', { name: 'YouTube 이용약관' })).toHaveAttribute(
    'href',
    'https://www.youtube.com/t/terms',
  );
});
