import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { authenticate, longWait, pdfWithPages, uploadWithApi } from './pdf-fixtures.js';

// This file owns its server and illustration provider so it can hold every provider answer,
// restart mid-job on the same SQLite file, and never share provider state with other files.
const port = process.env.PAGECANVAS_ILLUSTRATION_TEST_PORT || '4189';
const providerPort = process.env.PAGECANVAS_PROVIDER_TEST_PORT || '4193';
test.use({ baseURL: 'http://127.0.0.1:' + port });

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const held = { classify: [], image: [] };
let holdClassify = false;
let imageRequests = 0;
let provider;
let directory;
let server;

const hold = (kind) => new Promise((resolve) => held[kind].push(resolve));
// Answers the oldest held provider request of that kind with 'ok' or 'fail'.
async function release(kind, outcome) {
  await expect.poll(() => held[kind].length, longWait).toBeGreaterThan(0);
  held[kind].shift()(outcome);
}

async function startServer() {
  server = spawn(process.execPath, [fileURLToPath(new URL('../server.js', import.meta.url))], {
    env: {
      ...process.env, PORT: port, PAGECANVAS_DB: path.join(directory, 'library.sqlite'),
      CLOUDFLARE_ACCOUNT_ID: 'test-account', CLOUDFLARE_API_TOKEN: 'test-token',
      CLOUDFLARE_API_BASE_URL: 'http://127.0.0.1:' + providerPort,
    },
    stdio: process.env.DEBUG_ILLUSTRATION_SERVER ? 'inherit' : 'ignore',
  });
  await expect.poll(() => fetch(`http://127.0.0.1:${port}/api/session`).then((response) => response.status, () => 0), longWait).toBe(401);
}

async function stopServer() {
  if (!server) return;
  const exited = new Promise((resolve) => server.once('exit', resolve));
  server.kill('SIGKILL');
  await exited;
  server = undefined;
}

test.beforeAll(async () => {
  provider = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    response.setHeader('Content-Type', 'application/json');
    if (request.url.endsWith('/llama-3.3-70b-instruct-fp8-fast')) {
      if (holdClassify) await hold('classify');
      const eligible = /fox/.test(body.messages.find((message) => message.role === 'user').content);
      response.end(JSON.stringify({ success: true, result: { response: { eligible, prompt: eligible ? 'A fox' : '' } } }));
    } else if (request.url.endsWith('/flux-1-schnell')) {
      imageRequests += 1;
      const outcome = await hold('image');
      response.end(JSON.stringify(outcome === 'ok' ? { success: true, result: { image: png } } : { success: false }));
    } else {
      response.writeHead(404);
      response.end('{}');
    }
  });
  await new Promise((resolve) => provider.listen(Number(providerPort), '127.0.0.1', resolve));
  directory = await mkdtemp(path.join(tmpdir(), 'pagecanvas-illustrations-'));
  await startServer();
});

test.afterAll(async () => {
  await stopServer();
  for (const resolve of [...held.classify, ...held.image]) resolve('fail');
  provider.closeAllConnections();
  await new Promise((resolve) => provider.close(resolve));
  await rm(directory, { recursive: true, force: true, maxRetries: 5 });
});

test.beforeEach(() => {
  // Earlier tests' unanswered jobs fail so they cannot be mistaken for this test's work.
  for (const resolve of [...held.classify.splice(0), ...held.image.splice(0)]) resolve('fail');
  holdClassify = false;
});

const panel = (page) => page.getByRole('region', { name: 'Minh họa' });
const status = (page) => panel(page).getByRole('status');
const eligiblePdf = (pages) => pdfWithPages(pages, 'A fox in the forest');

// Counts what the reader asks of the illustration API.
function watch(page) {
  const traffic = { opens: 0, retries: 0, statusReads: 0, imageReads: 0 };
  page.on('request', (request) => {
    const url = new URL(request.url()).pathname;
    if (url.endsWith('/illustration/image')) traffic.imageReads += 1;
    else if (!url.endsWith('/illustration')) return;
    else if (request.method() === 'GET') traffic.statusReads += 1;
    else if (request.postData() === 'retry') traffic.retries += 1;
    else traffic.opens += 1;
  });
  return traffic;
}

async function openPdf(page, id, pages) {
  await page.goto('/read/' + id);
  await expect(page.locator('#position')).toHaveText(`1 / ${pages}`);
}

// Holds the next request matching the pattern until the returned function is called.
async function holdNext(page, pattern) {
  let answer;
  const answered = new Promise((resolve) => { answer = resolve; });
  await page.route(pattern, async (route) => {
    await answered;
    // The reader may have abandoned the request meanwhile.
    await route.continue().catch(() => {});
  }, { times: 1 });
  return answer;
}

test('the panel checks first, then shows each actual state with only its own action', async ({ page }) => {
  await authenticate(page, 'states@example.com');
  const id = await uploadWithApi(page, 'Fox.pdf', eligiblePdf(2));
  const answer = await holdNext(page, `**/api/pdfs/${id}/pages/1/illustration`);
  holdClassify = true;
  await openPdf(page, id, 2);

  // No response yet: checking feedback, never an inferred processing state.
  await expect(status(page)).toHaveText('Đang kiểm tra trạng thái minh họa…');
  await expect(panel(page).getByRole('button')).toHaveCount(0);
  answer();
  await expect(status(page)).toHaveText('Đang kiểm tra nội dung trang…');
  await expect(panel(page).getByRole('button')).toHaveCount(0);
  // The page shows assessing as soon as the job is claimed, before its text reaches the provider.
  await release('classify');
  holdClassify = false;
  await expect(status(page)).toHaveText('Đang tạo minh họa…');
  await expect(panel(page).getByRole('button')).toHaveCount(0);
  await release('image', 'ok');
  await expect(panel(page).getByRole('img', { name: 'Minh họa cho trang 1' })).toBeVisible();
  await expect(status(page)).toHaveText('Minh họa đã sẵn sàng.');
  await expect(panel(page).getByRole('button')).toHaveText(['Tạo lại']);

  await page.getByRole('button', { name: 'Trang sau' }).click();
  await expect(status(page)).toHaveText('Đang tạo minh họa…');
  await release('image', 'fail');
  await expect(status(page)).toHaveText('Không thể tạo minh họa. Vui lòng thử lại.');
  await expect(panel(page).getByRole('button')).toHaveText(['Thử lại']);
  await expect(panel(page).getByRole('img')).toHaveCount(0);
});

test('a skipped page explains why and offers no generation retry', async ({ page }) => {
  await authenticate(page, 'skipped@example.com');
  const id = await uploadWithApi(page, 'Heading.pdf', pdfWithPages(1, 'Chapter heading'));
  const started = imageRequests;
  await openPdf(page, id, 1);
  await expect(status(page)).toHaveText('Trang này không có đủ văn bản để tạo minh họa');
  await expect(panel(page).getByRole('button')).toHaveCount(0);
  await page.reload();
  await expect(status(page)).toHaveText('Trang này không có đủ văn bản để tạo minh họa');
  expect(imageRequests).toBe(started);
});

test('regeneration keeps the saved image, ignores repeated clicks and never refetches it while waiting', async ({ page }) => {
  const traffic = watch(page);
  await authenticate(page, 'regenerate@example.com');
  const id = await uploadWithApi(page, 'Fox.pdf', eligiblePdf(1));
  await openPdf(page, id, 1);
  await release('image', 'ok');
  const image = panel(page).getByRole('img', { name: 'Minh họa cho trang 1' });
  await expect(image).toBeVisible();
  await expect.poll(() => traffic.imageReads).toBe(1);

  await panel(page).getByRole('button', { name: 'Tạo lại' }).dblclick();
  await expect(status(page)).toContainText('Đang tạo minh họa…');
  await expect(status(page)).toContainText('Ảnh hiện tại vẫn được giữ');
  await expect(image).toBeVisible();
  await expect(panel(page).getByRole('button')).toHaveCount(0);
  expect(traffic.retries).toBe(1);
  // Status polling while the job runs never downloads the unchanged image again.
  const reads = traffic.statusReads;
  await expect.poll(() => traffic.statusReads, longWait).toBeGreaterThan(reads + 1);
  expect(traffic.imageReads).toBe(1);

  await release('image', 'fail');
  await expect(status(page)).toContainText('Không thể tạo minh họa. Vui lòng thử lại.');
  await expect(status(page)).toContainText('Ảnh trước đó vẫn được giữ');
  await expect(image).toBeVisible();
  await panel(page).getByRole('button', { name: 'Thử lại' }).click();
  await release('image', 'ok');
  await expect(panel(page).getByRole('button', { name: 'Tạo lại' })).toBeVisible();
  await expect(image).toBeVisible();
  // Only the finished replacement is downloaded.
  await expect.poll(() => traffic.imageReads).toBe(2);
  expect(traffic.retries).toBe(2);
});

test('a closed panel and the PDF tab still start processing and show only a small indicator', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await authenticate(page, 'hidden@example.com');
  const heading = await uploadWithApi(page, 'Heading.pdf', pdfWithPages(1, 'Chapter heading'));
  await openPdf(page, heading, 1);
  await page.getByRole('button', { name: 'Ẩn minh họa' }).click();

  const id = await uploadWithApi(page, 'Fox.pdf', eligiblePdf(2));
  const started = imageRequests;
  await openPdf(page, id, 2);
  await expect.poll(() => imageRequests).toBe(started + 1);
  const toggle = page.getByRole('button', { name: /^Hiện minh họa/ });
  await expect(toggle).toHaveAccessibleName('Hiện minh họa · đang tạo');
  await expect(panel(page)).toBeHidden();
  // The hidden panel's state is still announced politely, once per change.
  await expect(page.getByRole('status').filter({ hasText: 'Minh họa: đang tạo' })).toHaveCount(1);

  // Waiting for an illustration never blocks reading.
  await page.getByRole('button', { name: 'Trang sau' }).click();
  await expect(page.locator('#position')).toHaveText('2 / 2');
  await expect(page.getByText('A fox in the forest page 2', { exact: true })).toBeVisible();
  await expect.poll(() => imageRequests).toBe(started + 2);
  await page.getByRole('button', { name: 'Trang trước' }).click();
  await expect(page.locator('#position')).toHaveText('1 / 2');
  await release('image', 'ok');
  await expect(toggle).toHaveAccessibleName('Hiện minh họa · đã có');
  await expect(panel(page)).toBeHidden();

  await page.setViewportSize({ width: 390, height: 844 });
  const pdfTab = page.getByRole('tab', { name: 'PDF' });
  const illustrationTab = page.getByRole('tab', { name: /^Minh họa/ });
  await expect(pdfTab).toHaveAttribute('aria-selected', 'true');
  await expect(illustrationTab).toHaveAccessibleName('Minh họa · đã có');
  await page.getByRole('button', { name: 'Trang sau' }).click();
  await release('image', 'fail');
  await expect(illustrationTab).toHaveAccessibleName('Minh họa · lỗi');
  await expect(pdfTab).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('A fox in the forest page 2', { exact: true })).toBeVisible();
});

test('status and image fetch failures reload what failed without starting generation', async ({ page }) => {
  const traffic = watch(page);
  await authenticate(page, 'reload@example.com');
  const id = await uploadWithApi(page, 'Fox.pdf', eligiblePdf(2));
  // When the opening request itself fails, the reload repeats that opening: the page's first job.
  await page.route(`**/api/pdfs/${id}/pages/1/illustration`, (route) => route.abort(), { times: 1 });
  const notStarted = imageRequests;
  await openPdf(page, id, 2);
  await expect(status(page)).toHaveText('Không thể tải trạng thái minh họa.');
  await expect(panel(page).getByRole('button')).toHaveText(['Tải lại trạng thái']);
  expect(imageRequests).toBe(notStarted);
  await panel(page).getByRole('button', { name: 'Tải lại trạng thái' }).click();
  await expect(status(page)).toHaveText('Đang tạo minh họa…');
  await release('image', 'ok');
  await expect(panel(page).getByRole('img')).toBeVisible();
  expect(imageRequests).toBe(notStarted + 1);

  // An image download failure offers an image reload only.
  await page.route(`**/api/pdfs/${id}/pages/1/illustration/image`, (route) => route.abort(), { times: 1 });
  await page.reload();
  await expect(status(page)).toHaveText('Không thể tải ảnh minh họa.');
  await expect(panel(page).getByRole('button')).toHaveText(['Tải lại ảnh']);
  const beforeImage = { ...traffic };
  await panel(page).getByRole('button', { name: 'Tải lại ảnh' }).click();
  await expect(panel(page).getByRole('img')).toBeVisible();
  expect(traffic.imageReads).toBe(beforeImage.imageReads + 1);
  expect(traffic.retries).toBe(0);
  expect(traffic.opens).toBe(beforeImage.opens);

  // A status read failure while generating offers a status reload; it shows the real outcome.
  await page.getByRole('button', { name: 'Trang sau' }).click();
  await expect(status(page)).toHaveText('Đang tạo minh họa…');
  const statusPath = `**/api/pdfs/${id}/pages/2/illustration`;
  await page.route(statusPath, (route) => route.request().method() === 'GET' ? route.abort() : route.continue());
  await expect(status(page)).toHaveText('Không thể tải trạng thái minh họa.', longWait);
  await expect(panel(page).getByRole('button')).toHaveText(['Tải lại trạng thái']);
  await release('image', 'fail');
  await page.unroute(statusPath);
  const generated = imageRequests;
  await panel(page).getByRole('button', { name: 'Tải lại trạng thái' }).click();
  await expect(status(page)).toHaveText('Không thể tạo minh họa. Vui lòng thử lại.');
  await expect(panel(page).getByRole('button')).toHaveText(['Thử lại']);
  expect(traffic.retries).toBe(0);
  expect(imageRequests).toBe(generated);
});

test('late results stay with their own page and returning shows the saved image', async ({ page }) => {
  const traffic = watch(page);
  await authenticate(page, 'late@example.com');
  const id = await uploadWithApi(page, 'Fox.pdf', eligiblePdf(3));
  await openPdf(page, id, 3);
  await expect.poll(() => held.image.length).toBe(1);
  await page.getByRole('button', { name: 'Trang sau' }).click();
  await expect(page.locator('#position')).toHaveText('2 / 3');
  await expect.poll(() => held.image.length).toBe(2);

  // Page 1 finishes while page 2 is open: page 2 keeps its own state.
  await release('image', 'ok');
  const reads = traffic.statusReads;
  await expect.poll(() => traffic.statusReads, longWait).toBeGreaterThan(reads + 1);
  await expect(status(page)).toHaveText('Đang tạo minh họa…');
  await expect(panel(page).getByRole('img')).toHaveCount(0);

  // A held answer for page 3 that arrives after leaving it cannot reach page 2.
  const answer = await holdNext(page, `**/api/pdfs/${id}/pages/3/illustration`);
  await page.getByRole('button', { name: 'Trang sau' }).click();
  await expect(status(page)).toHaveText('Đang kiểm tra trạng thái minh họa…');
  await page.getByRole('button', { name: 'Trang trước' }).click();
  await expect(page.locator('#position')).toHaveText('2 / 3');
  answer();
  // Let page 2 poll again after the late answer before checking it kept its own state.
  const afterAnswer = traffic.statusReads;
  await expect.poll(() => traffic.statusReads, longWait).toBeGreaterThan(afterAnswer);
  await expect(status(page)).toHaveText('Đang tạo minh họa…');
  await expect(panel(page).getByRole('img')).toHaveCount(0);

  await page.getByRole('button', { name: 'Trang trước' }).click();
  await expect(panel(page).getByRole('img', { name: 'Minh họa cho trang 1' })).toBeVisible();
  await expect(panel(page).getByRole('button')).toHaveText(['Tạo lại']);
});

test('a restart marks the active job failed and Retry recovers it', async ({ page }) => {
  await authenticate(page, 'restart@example.com');
  const id = await uploadWithApi(page, 'Fox.pdf', eligiblePdf(1));
  await openPdf(page, id, 1);
  await expect(status(page)).toHaveText('Đang tạo minh họa…');
  await expect.poll(() => held.image.length).toBe(1);

  await stopServer();
  // The killed server's job can no longer receive an answer; fail it so nothing is left waiting.
  for (const resolve of held.image.splice(0)) resolve('fail');
  await startServer();
  await page.reload();
  await expect(status(page)).toHaveText('Không thể tạo minh họa. Vui lòng thử lại.');
  await panel(page).getByRole('button', { name: 'Thử lại' }).click();
  await expect(status(page)).toHaveText('Đang tạo minh họa…');
  await release('image', 'ok');
  await expect(panel(page).getByRole('img', { name: 'Minh họa cho trang 1' })).toBeVisible();
});
