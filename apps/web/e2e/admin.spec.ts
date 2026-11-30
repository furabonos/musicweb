import { expect, test } from '@playwright/test';
import { seedPlaylist } from '../../../tools/seed-emulator.ts';
import { readFileSync } from 'node:fs';
import { ask, resetCatalog, signIn } from './helpers';

/** 관리자 화면 (SPEC 4.11, T22): 비관리자 거부, 긴급 정지가 다른 세션에 바로 적용, 검색 문장 미노출 */
const SECRET = 'my private search sentence 12345';

test.beforeEach(async () => {
  await resetCatalog();
  await seedPlaylist({ id: 'adminSeen1', state: 'saved', songs: [1, 2], privateText: SECRET });
});

test('비관리자는 /admin에서 접근 거부 화면', async ({ page }) => {
  await page.goto('/admin');
  await signIn(page, 'someone@example.com');
  await expect(page.getByRole('alert')).toContainText('접근할 수 없습니다');
  await expect(page.getByRole('heading', { name: '긴급 정지' })).toHaveCount(0);
});

test('관리자가 긴급 정지(만들기)를 끄면 다른 관리자의 만들기가 즉시 실패하고, 켜면 된다', async ({
  page,
  browser,
}) => {
  await page.goto('/admin');
  await signIn(page);
  await expect(page.getByRole('heading', { name: '방송국 조정실' })).toBeVisible();
  // 검색 문장은 관리자 화면에도 기본으로 나오지 않는다
  await expect(page.locator('body')).not.toContainText(SECRET);

  const otherContext = await browser.newContext();
  const other = await otherContext.newPage();
  await other.goto('/');
  await signIn(other, 'admin2@example.com');

  const create = page.getByRole('checkbox', { name: '재생목록 만들기' });
  await expect(create).toBeChecked();
  // 화면은 서버가 저장한 뒤 다시 불러온 값으로 바뀐다(낙관적 갱신 없음)
  await create.click();
  await expect(page.getByText('저장했습니다.')).toBeVisible();
  await expect(create).not.toBeChecked();

  await other.getByLabel('Describe the music you want').fill('10 songs like Doja by Central Cee');
  await other.getByRole('button', { name: 'Make it' }).click();
  await expect(other.getByRole('alert')).toContainText('paused right now');

  await create.click();
  await expect(create).toBeChecked();
  await ask(other, '10 songs like Doja by Central Cee', 'Make it', 'Describe the music you want');
  await expect(other.locator('ol.songs > li')).toHaveCount(10);
  await otherContext.close();
});

test('처음 목록 넣기: 누르면 넣은 수·건너뛴 수가 보이고, 다시 누르면 전부 건너뜀 (T46)', async ({
  page,
}) => {
  // 화면 코드는 서버 파일을 import하지 않는다. 시험은 목록 파일을 읽기만 한다
  const starter = JSON.parse(
    readFileSync(
      new URL('../../../functions/src/data/starter-artists.json', import.meta.url),
      'utf8',
    ),
  ) as { artists: { name: string; group: string }[] };
  const total = starter.artists.length;
  const one = starter.artists.find((a) => a.group === 'ko')?.name ?? '';
  expect(one).not.toBe('');
  await page.goto('/admin');
  await signIn(page);
  const button = page.getByRole('button', { name: '처음 목록 넣기' });
  await button.click();
  // 가짜 곡 목록(seedDemoCatalog)은 수집 대상 아티스트를 만들지 않으므로 전부 들어간다
  await expect(page.getByRole('status')).toHaveText(`처음 목록: ${total}명 넣음, 0명 건너뜀.`);
  // 넣은 아티스트가 수집 대상 표에 보인다(서버에서 다시 읽은 값)
  await expect(page.getByRole('cell', { name: one, exact: true })).toBeVisible();

  await button.click();
  await expect(page.getByRole('status')).toHaveText(`처음 목록: 0명 넣음, ${total}명 건너뜀.`);
});

test('방문하면 관리자 통계의 오늘 방문자가 늘고, 같은 브라우저로 다시 열면 그대로 (T48)', async ({
  page,
  browser,
}) => {
  // 관리자 브라우저도 방문으로 센다. 그 세기가 끝난 뒤의 숫자를 기준으로 삼는다
  const own = page.waitForResponse((r) => r.url().includes('site-visit'));
  await page.goto('/admin');
  await own;
  await signIn(page);
  const today = page.getByRole('region', { name: /^오늘 / });
  const visitors = today.getByRole('definition').first();
  await expect(visitors).toHaveText(/^\d[\d,]*$/);
  const before = Number((await visitors.textContent())?.replace(/,/g, ''));

  const visitor = await browser.newContext();
  const other = await visitor.newPage();
  const counted = other.waitForResponse((r) => r.url().includes('site-visit'));
  await other.goto('/');
  expect((await counted).ok()).toBe(true);
  // 같은 브라우저로 다시 열면 부르지 않는다(저장한 날짜가 오늘)
  let again = 0;
  other.on('request', (r) => {
    if (r.url().includes('site-visit')) again++;
  });
  // 서버를 부르지 않는 화면으로 간다(/status는 서버가 60초 기억해 뒤 시험의 현황판 수치를 가린다)
  await other.goto('/privacy');
  await expect(other.getByRole('heading', { name: 'Privacy Policy' })).toBeVisible();
  expect(again).toBe(0);
  await visitor.close();

  await page.reload();
  await expect(visitors).toHaveText(String(before + 1).replace(/\B(?=(\d{3})+(?!\d))/g, ','));
});

test('위쪽 "관리자 페이지" 링크는 관리자 계정에만 보이고, 누르면 관리자 화면 (T49)', async ({
  page,
  browser,
}) => {
  await page.goto('/');
  await signIn(page);
  const link = page.getByRole('link', { name: '관리자 페이지' });
  await expect(link).toBeVisible();
  await link.click();
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByRole('heading', { name: '방송국 조정실' })).toBeVisible();

  const ctx = await browser.newContext();
  const other = await ctx.newPage();
  await other.goto('/');
  await signIn(other, 'someone@example.com');
  await expect(other.getByRole('link', { name: 'My sets' })).toBeVisible();
  await expect(other.getByRole('link', { name: '관리자 페이지' })).toHaveCount(0);
  await ctx.close();
});
