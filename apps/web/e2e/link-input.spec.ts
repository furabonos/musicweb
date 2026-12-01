import { expect, test } from '@playwright/test';
import { setRuntime } from '../../../tools/seed-emulator.ts';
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

test('틀 수 없는 영상이면 안내하고 만들지 않는다', async ({ page }) => {
  await page.goto('/');
  await signIn(page, 'linker2@example.com');
  await paste(page, 'https://youtu.be/fakeNoEmbed');
  await expect(page.getByTestId('link-note')).toContainText("can't be played here");
  await expect(page.getByTestId('link-confirm')).toHaveCount(0);
  await expect(page.locator('ol.songs > li')).toHaveCount(0);
});

test('YouTube 분류가 음악이 아닌 영상도 이름으로 찾으면 재생목록 (분류 22, 실제로 흔함)', async ({
  page,
}) => {
  await page.goto('/');
  await signIn(page, 'linker3@example.com');
  await paste(page, 'https://www.youtube.com/watch?v=fakeCat2201&list=RDfakeCat2201&start_radio=1');
  const form = page.getByTestId('link-confirm');
  await expect(form.getByLabel('Artist')).toHaveValue('Central Cee');
  await form.getByRole('button', { name: 'Make a set from this song' }).click();
  await expect(page.locator('ol.songs > li')).toHaveCount(10);
});

test('음악 정보에 없는 곡도 같은 채널의 곡으로 재생목록, 영상 제목·채널(YouTube 출처)과 정확도 안내 (T38)', async ({
  page,
}) => {
  await page.goto('/');
  await signIn(page, 'linker4@example.com');
  await paste(page, 'https://youtu.be/fakeOnDemo1');
  const form = page.getByTestId('link-confirm');
  await expect(form.getByLabel('Artist')).toHaveValue('Unknown Producer');
  await form.getByLabel('Artist').fill('Typed Private Name');
  await form.getByRole('button', { name: 'Make a set from this song' }).click();
  await expect(page.getByRole('heading', { name: 'Your set' })).toBeVisible();
  await expect(page.locator('ol.songs > li')).toHaveCount(10);
  await expect(
    page.getByText('Based on video: Unknown Producer - Beat Tape (Official Audio) · Demo Uploads'),
  ).toBeVisible();
  await expect(page.getByText('(Video title and channel: YouTube)')).toBeVisible();
  await expect(page.getByText(/may be less accurate/)).toBeVisible();
  await expect(
    page.locator('ol.songs').getByText('Uploaded on the same channel.').first(),
  ).toBeVisible();
  // 확인 창에 쓴 이름은 결과 화면에 나오지 않는다
  await expect(page.locator('body')).not.toContainText('Typed Private Name');
  await expect(page.getByRole('button', { name: 'More detail' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
});

test('곡을 못 찾으면 YouTube에서 찾아보기 → 결과 5개(YouTube 출처)에서 고르기 → 확인 → 재생목록 (T37)', async ({
  page,
}) => {
  await page.goto('/');
  await signIn(page, 'searcher@example.com');
  await page
    .getByLabel('Describe the music you want')
    .fill('10 songs like Hidden Track by Unlisted Singer');
  await page.getByRole('button', { name: 'Make it' }).click();
  await expect(page.getByRole('alert')).toContainText("couldn't find that song");
  await page.getByRole('button', { name: 'Search YouTube' }).click();
  const results = page.getByTestId('seed-search').getByRole('listitem');
  await expect(results).toHaveCount(5);
  await expect(page.getByText('(Search results: YouTube)')).toBeVisible();
  await results.first().getByRole('button').click();
  const form = page.getByTestId('link-confirm');
  await expect(form.getByLabel('Artist')).toHaveValue('Unlisted Singer');
  await form.getByRole('button', { name: 'Make a set from this song' }).click();
  // 음악 정보에 없는 곡이라 같은 채널(가짜 곡 목록 채널)의 곡으로 만든다(T38)
  await expect(page.locator('ol.songs > li')).toHaveCount(10);
  await expect(page.getByText(/may be less accurate/)).toBeVisible();
});

test('검색창에 곡 이름만 쳐도 YouTube에서 찾아보기로 이어진다 (D-068)', async ({ page }) => {
  await page.goto('/');
  await signIn(page, 'searcher3@example.com');
  await page.getByLabel('Describe the music you want').fill('hidden track');
  await page.getByRole('button', { name: 'Make it' }).click();
  await page.getByRole('button', { name: 'Search YouTube' }).click();
  await expect(page.getByTestId('seed-search').getByRole('listitem')).toHaveCount(5);
});

test('기준 곡 검색 몫을 다 쓰면 YouTube 주소를 붙여 넣으라고 안내한다 (T37)', async ({ page }) => {
  await setRuntime({ ytSearchSeed: 0 });
  await page.goto('/');
  await signIn(page, 'searcher2@example.com');
  await page
    .getByLabel('Describe the music you want')
    .fill('10 songs like Hidden Track by Unlisted Singer');
  await page.getByRole('button', { name: 'Make it' }).click();
  await page.getByRole('button', { name: 'Search YouTube' }).click();
  await expect(page.getByTestId('seed-search')).toContainText('No more searches today');
  await expect(page.getByTestId('seed-search').getByRole('listitem')).toHaveCount(0);
});
