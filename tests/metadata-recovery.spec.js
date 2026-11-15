import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { authenticate, card, longWait, pagesOnlyPdf, pdfWithPages, summaries, unreadablePdf, uploadWithApi } from './metadata-fixtures.js';

// These tests own their server so they can kill it mid-extraction and restart it on the same SQLite file.
const port = process.env.PAGECANVAS_RECOVERY_TEST_PORT || '4188';
const extractionMs = 1500;
const batchSize = 3;
test.use({ baseURL: 'http://127.0.0.1:' + port });

let directory;
let server;

async function startServer() {
  server = spawn(process.execPath, [fileURLToPath(new URL('../server.js', import.meta.url))], {
    env: {
      ...process.env, PORT: port, PAGECANVAS_DB: path.join(directory, 'library.sqlite'),
      PAGECANVAS_METADATA_DELAY_MS: String(extractionMs),
    },
    stdio: 'ignore',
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

test.beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'pagecanvas-recovery-'));
  await startServer();
});
test.afterEach(async () => {
  await stopServer();
  await rm(directory, { recursive: true, force: true, maxRetries: 5 });
});

const retryPath = (id) => `/api/pdfs/${id}/retry-metadata`;
const post = (tab, url) => tab.request.post(url, { headers: { 'X-PageCanvas': '1' }, data: '' });
const countBy = (copies, metadata) => copies.filter((copy) => copy.metadata === metadata).length;

test('unfinished metadata resumes in small batches after a restart and keeps persisted results', async ({ page }) => {
  test.setTimeout(90_000);
  await authenticate(page, 'resume@example.com');
  const total = 8;
  for (let index = 0; index < total; index++) await uploadWithApi(page, `Resume ${index}.pdf`, pdfWithPages(1, 'Resume ' + index));
  await expect.poll(async () => countBy(await summaries(page), 'ready'), longWait).toBeGreaterThanOrEqual(2);
  const finished = (await summaries(page)).filter((copy) => copy.metadata === 'ready').map((copy) => copy.id);
  await stopServer();
  await startServer();

  // A library visit starts one small batch; the rest waits for later visits and nothing finished is redone.
  const visit = await summaries(page);
  expect(visit.filter((copy) => finished.includes(copy.id)).every((copy) => copy.metadata === 'ready')).toBe(true);
  expect(countBy(visit, 'processing')).toBeGreaterThan(0);
  expect(countBy(visit, 'processing')).toBeLessThanOrEqual(batchSize);
  expect(countBy(visit, 'missing')).toBeGreaterThan(0);
  expect(visit.every((copy) => ['ready', 'processing', 'missing'].includes(copy.metadata))).toBe(true);

  await page.reload();
  for (let index = 0; index < total; index++) {
    await expect(card(page, `Resume ${index}.pdf`).getByText('1 trang', { exact: true })).toBeVisible({ timeout: 40_000 });
  }
  const copies = await summaries(page);
  expect(copies.every((copy) => copy.metadata === 'ready' && copy.lastOpened == null && copy.position == null)).toBe(true);
  for (const { id } of copies) expect((await page.request.get(`/api/pdfs/${id}/pages/1/illustration`)).status()).toBe(404);
});

test('recorded failures wait for an explicit keyboard retry and keep partial results', async ({ page }) => {
  test.setTimeout(60_000);
  await authenticate(page, 'failed@example.com');
  const brokenId = await uploadWithApi(page, 'Broken.pdf', unreadablePdf());
  const partialId = await uploadWithApi(page, 'Partial.pdf', pagesOnlyPdf());
  const statusOf = async (id) => (await summaries(page)).find((copy) => copy.id === id);
  await expect.poll(async () => [(await statusOf(brokenId)).metadata, (await statusOf(partialId)).metadata], longWait)
    .toEqual(['failed', 'failed']);
  expect(await statusOf(partialId)).toMatchObject({ pages: 1, thumbnail: null });

  // Visits and restarts never retry a recorded failure, unlike never-processed or interrupted work.
  for (const attempt of [1, 2]) {
    expect((await summaries(page)).map((copy) => copy.metadata)).toEqual(['failed', 'failed']);
    if (attempt === 1) {
      await stopServer();
      await startServer();
    }
  }
  await page.reload();
  const partial = card(page, 'Partial.pdf');
  await expect(partial.getByText('1 trang', { exact: true })).toBeVisible();
  await expect(partial.getByText('Không thể tạo ảnh xem trước hoặc đếm trang.')).toBeVisible();

  const broken = card(page, 'Broken.pdf');
  const retry = broken.getByRole('button', { name: 'Thử lại ảnh xem trước và số trang của Broken.pdf' });
  await broken.getByRole('link', { name: 'Broken.pdf' }).focus();
  await page.keyboard.press('Tab');
  await expect(retry).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(broken.getByText('Đang tạo ảnh xem trước và đếm trang…')).toBeVisible();
  await expect(broken.getByRole('status')).toBeFocused();
  // Only the document whose retry was requested was reprocessed.
  expect((await statusOf(partialId)).metadata).toBe('failed');
  await expect(broken.getByText('Không thể tạo ảnh xem trước hoặc đếm trang.')).toBeVisible(longWait);
  await expect(retry).toBeVisible();
  expect(await statusOf(brokenId)).toMatchObject({ metadata: 'failed', pages: null, thumbnail: null, lastOpened: null, position: null });
});

test('backfill and retry never reach another account\'s documents', async ({ page, browser, request }) => {
  test.setTimeout(60_000);
  await authenticate(page, 'owner@example.com');
  const failedId = await uploadWithApi(page, 'Failed.pdf', unreadablePdf());
  await expect.poll(async () => (await summaries(page))[0].metadata, longWait).toBe('failed');
  const pendingIds = [];
  for (let index = 0; index < 4; index++) pendingIds.push(await uploadWithApi(page, `Waiting ${index}.pdf`, pdfWithPages(1, 'Waiting ' + index)));
  await stopServer();
  await startServer();

  const other = await browser.newPage();
  try {
    await authenticate(other, 'neighbour@example.com');
    const mineId = await uploadWithApi(other, 'Mine.pdf', pdfWithPages(1, 'Mine'));
    await expect.poll(async () => (await summaries(other))[0].metadata, longWait).toBe('ready');
    // Anything wrongly queued by the neighbour's visit would have finished ahead of Mine.pdf.
    for (const id of pendingIds) expect((await page.request.get(`/api/pdfs/${id}/thumbnail`)).status()).toBe(404);

    expect((await post(other, retryPath(failedId))).status()).toBe(404);
    expect((await post(other, retryPath('00000000-0000-0000-0000-000000000000'))).status()).toBe(404);
    expect((await request.post(retryPath(failedId), { headers: { 'X-PageCanvas': '1' }, data: '' })).status()).toBe(401);
    expect((await post(page, retryPath(failedId))).status()).toBe(200);
    expect((await summaries(page)).find((copy) => copy.id === failedId).metadata).toBe('processing');
    // A document that is not failed has nothing to retry.
    expect((await post(other, retryPath(mineId))).status()).toBe(200);
    expect((await summaries(other))[0].metadata).toBe('ready');
    expect((await summaries(other)).length).toBe(1);
  } finally {
    await other.close();
  }
});
