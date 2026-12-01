import { test, expect } from '@playwright/test';
import { authenticate, pdfWithPages, uploadWithApi } from './pdf-fixtures.js';
import { controlledProvider, ownServer, viteDevServer } from './test-servers.js';

// React StrictMode mounts every effect twice in development. Reading through the Vite dev server
// must still record one visit, one move per page change and one illustration request per page.
const backendPort = Number(process.env.PAGECANVAS_DEV_BACKEND_PORT || 4197);
const providerPort = Number(process.env.PAGECANVAS_DEV_PROVIDER_PORT || 4198);
const vitePort = Number(process.env.PAGECANVAS_DEV_VITE_PORT || 5197);
test.use({ baseURL: 'http://localhost:' + vitePort });

let provider;
let backend;
let vite;
test.beforeAll(async () => {
  provider = await controlledProvider(providerPort);
  backend = await ownServer({ port: backendPort, providerPort });
  vite = await viteDevServer({ port: vitePort, backendPort });
});
test.afterAll(async () => {
  await vite?.stop();
  await backend?.discard();
  await provider?.close();
});

test('development effect remounts send no duplicate activity or illustration requests', async ({ page }) => {
  test.setTimeout(90_000);
  const sent = { opened: 0, moves: [], illustrations: [], downloads: 0 };
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (/^\/api\/pdfs\/[\da-f-]{36}$/.test(path)) sent.downloads += 1;
    if (path.endsWith('/activity')) {
      const body = request.postDataJSON();
      if (body.opened) sent.opened += 1;
      else sent.moves.push(body.page);
    }
    const page = path.match(/\/pages\/(\d+)\/illustration$/)?.[1];
    if (page && request.method() === 'POST') sent.illustrations.push(Number(page));
  });

  await authenticate(page, 'strict-mode@example.com');
  const id = await uploadWithApi(page, 'Fox.pdf', pdfWithPages(2, 'A fox in the forest'));
  await page.goto('/read/' + id);
  await expect(page.locator('#position')).toHaveText('1 / 2', { timeout: 30_000 });
  await expect(page.getByText('A fox in the forest page 1', { exact: true })).toBeVisible();
  await expect.poll(() => provider.waiting('image')).toBe(1);
  await expect.poll(() => sent.opened).toBe(1);

  const moved = page.waitForResponse((response) => response.url().endsWith('/activity')
    && response.request().postDataJSON()?.page === 2);
  await page.getByRole('button', { name: 'Trang sau' }).click();
  await moved;
  await expect.poll(() => provider.waiting('image')).toBe(2);
  await provider.release('image', 'ok');
  await provider.release('image', 'ok');
  await expect(page.getByRole('region', { name: 'Minh họa' }).getByRole('img')).toBeVisible();

  // The PDF download effect ran twice, so the remount really happened; the guarded work did not repeat.
  expect(sent.downloads).toBeGreaterThanOrEqual(2);
  expect(sent.opened).toBe(1);
  expect(sent.moves).toEqual([2]);
  expect(sent.illustrations).toEqual([1, 2]);
  expect(provider.imageRequests).toBe(2);
});
