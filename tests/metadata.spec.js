import { test, expect } from '@playwright/test';

// The metadata project's server extracts at most two PDFs at a time and takes at least this long for each.
const concurrency = 2;
const extractionMs = 1500;

function pdfWithPages(count, label) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${Array.from({ length: count }, (_, i) => `${3 + i} 0 R`).join(' ')}] /Count ${count} >>`,
    ...Array.from({ length: count }, (_, i) =>
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << /Font << /F1 ${3 + count} 0 R >> >> /Contents ${4 + count + i} 0 R >>`),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...Array.from({ length: count }, (_, i) => {
      const content = `BT /F1 24 Tf 40 300 Td (${label} page ${i + 1}) Tj ET\n`;
      return `<< /Length ${content.length} >>\nstream\n${content}endstream`;
    }),
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

// Passes the server's cheap upload check but cannot be parsed, so extraction records a failure.
const unreadablePdf = () => Buffer.from('%PDF-1.4\nthis is not a PDF document\n');

async function authenticate(tab, email) {
  await tab.goto('/');
  await tab.getByLabel('Email').fill(email);
  await tab.getByLabel('Mật khẩu').fill('password-for-tests');
  await tab.getByRole('button', { name: 'Tạo tài khoản', exact: true }).click();
  await expect(tab.getByRole('heading', { name: 'Thư viện riêng' })).toBeVisible();
}

async function uploadWithApi(tab, name, buffer) {
  const response = await tab.request.post('/api/pdfs?name=' + encodeURIComponent(name), {
    headers: { 'X-PageCanvas': '1' }, data: buffer,
  });
  expect(response.ok()).toBe(true);
  return (await response.json()).id;
}

const summaries = async (tab) => (await tab.request.get('/api/pdfs')).json();
const card = (tab, name) => tab.locator('#copies li').filter({ hasText: name });
const longWait = { timeout: 20_000 };

test('an uploaded PDF becomes a card with a private thumbnail and page count, without activity or jobs', async ({ page }) => {
  const fullPdfRequests = [];
  page.on('request', (request) => {
    if (/^\/api\/pdfs\/[0-9a-f-]{36}$/.test(new URL(request.url()).pathname)) fullPdfRequests.push(request.url());
  });
  await authenticate(page, 'card@example.com');
  await page.getByLabel('Chọn PDF').setInputFiles({ name: 'Cards.pdf', mimeType: 'application/pdf', buffer: pdfWithPages(3, 'Cards') });
  await page.getByRole('button', { name: 'Tải lên' }).click();

  // Storage is reported as successful while metadata is still being produced.
  await expect(page.getByRole('status', { name: 'Kết quả tải lên' })).toContainText('Đã tải PDF lên.');
  const cards = card(page, 'Cards.pdf');
  await expect(cards.getByText('Đang tạo ảnh xem trước và đếm trang…')).toBeVisible();
  await expect(cards.getByRole('img', { name: 'Đang tạo ảnh xem trước' })).toBeVisible();
  await expect(cards.getByRole('link', { name: 'Cards.pdf' })).toBeVisible();
  expect(await summaries(page)).toMatchObject([{ metadata: 'processing', pages: null, thumbnail: null }]);

  await expect(cards.getByText('3 trang', { exact: true })).toBeVisible(longWait);
  await expect(cards.getByText('Đang tạo ảnh xem trước và đếm trang…')).toHaveCount(0);
  const thumbnail = cards.getByRole('img', { name: 'Ảnh xem trước trang đầu của Cards.pdf' });
  await expect(thumbnail).toBeVisible();
  await expect.poll(() => thumbnail.evaluate((image) => image.complete && image.naturalWidth)).toBeGreaterThan(0);

  const [copy] = await summaries(page);
  expect(copy).toMatchObject({ name: 'Cards.pdf', metadata: 'ready', pages: 3, position: null, lastOpened: null });
  expect(copy.thumbnail).toBe(`/api/pdfs/${copy.id}/thumbnail`);
  // Neither reading activity nor an illustration job was created by extraction.
  expect((await page.request.get(`/api/pdfs/${copy.id}/pages/1/illustration`)).status()).toBe(404);
  await expect(cards.locator('time')).toHaveCount(0);
  // The library showed the card without downloading the full PDF.
  expect(fullPdfRequests).toEqual([]);
});

test('extraction runs with bounded concurrency', async ({ page }) => {
  test.setTimeout(60_000);
  await authenticate(page, 'bounded@example.com');
  const total = 6;
  const started = Date.now();
  for (let index = 0; index < total; index++) await uploadWithApi(page, `Bounded ${index}.pdf`, pdfWithPages(2, 'Bounded ' + index));

  // Every extraction takes at least extractionMs, so only `concurrency` can finish per interval.
  const violations = [];
  await expect.poll(async () => {
    const copies = await summaries(page);
    const elapsed = Date.now() - started;
    const ready = copies.filter((copy) => copy.metadata === 'ready').length;
    if (ready > concurrency * Math.floor(elapsed / extractionMs)) violations.push({ ready, elapsed });
    expect(copies.every((copy) => ['processing', 'ready'].includes(copy.metadata))).toBe(true);
    return ready;
  }, { timeout: 40_000, intervals: [100] }).toBe(total);
  expect(violations).toEqual([]);
});

test('reading works while extraction is pending, and failed extraction leaves an honest placeholder', async ({ page }) => {
  test.setTimeout(60_000);
  await authenticate(page, 'reading@example.com');
  // Fill both extraction slots so later uploads wait their turn.
  for (let index = 0; index < 4; index++) await uploadWithApi(page, `Filler ${index}.pdf`, pdfWithPages(1, 'Filler ' + index));
  const slowId = await uploadWithApi(page, 'Slow.pdf', pdfWithPages(2, 'Slow'));
  const brokenId = await uploadWithApi(page, 'Broken.pdf', unreadablePdf());
  await page.reload();

  const slow = card(page, 'Slow.pdf');
  await expect(slow.getByText('Đang tạo ảnh xem trước và đếm trang…')).toBeVisible();
  await expect(slow.getByText(/\d+ trang/)).toHaveCount(0);
  await slow.getByRole('link', { name: 'Slow.pdf' }).click();
  await expect(page).toHaveURL(`/read/${slowId}`);
  await expect(page.getByText('Slow page 1', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Thư viện', exact: true }).click();

  const broken = card(page, 'Broken.pdf');
  await expect(broken.getByText('Không thể tạo ảnh xem trước hoặc đếm trang.')).toBeVisible(longWait);
  await expect(broken.getByRole('img', { name: 'Không có ảnh xem trước' })).toBeVisible();
  await expect(broken.getByText(/\d+ trang/)).toHaveCount(0);
  await expect(broken.getByRole('link', { name: 'Broken.pdf' })).toHaveAttribute('href', `/read/${brokenId}`);
  await expect(card(page, 'Slow.pdf').getByText('2 trang', { exact: true })).toBeVisible(longWait);

  const copies = await summaries(page);
  expect(copies.find((copy) => copy.id === brokenId)).toMatchObject({
    metadata: 'failed', pages: null, thumbnail: null, position: null, lastOpened: null,
  });
  // Only the document the reader opened has activity; extraction recorded none for the others.
  expect(copies.filter((copy) => copy.lastOpened != null).map((copy) => copy.id)).toEqual([slowId]);
  expect(copies.filter((copy) => copy.id !== slowId).every((copy) => copy.position === null)).toBe(true);
});

test('thumbnails are private to the owning account', async ({ page, browser, request }) => {
  test.setTimeout(60_000);
  await authenticate(page, 'owner@example.com');
  const id = await uploadWithApi(page, 'Private.pdf', pdfWithPages(1, 'Private'));
  await expect.poll(async () => (await summaries(page))[0].metadata, longWait).toBe('ready');

  const own = await page.request.get(`/api/pdfs/${id}/thumbnail`);
  expect(own.status()).toBe(200);
  expect(own.headers()['content-type']).toBe('image/png');
  expect(own.headers()['cache-control']).toContain('private');
  expect((await own.body()).subarray(1, 4).toString()).toBe('PNG');
  const cached = await page.request.get(`/api/pdfs/${id}/thumbnail`, { headers: { 'If-None-Match': own.headers().etag } });
  expect(cached.status()).toBe(304);

  expect((await request.get(`/api/pdfs/${id}/thumbnail`)).status()).toBe(401);
  const other = await browser.newPage();
  try {
    await authenticate(other, 'intruder@example.com');
    const denied = await other.request.get(`/api/pdfs/${id}/thumbnail`, { headers: { 'If-None-Match': own.headers().etag } });
    expect(denied.status()).toBe(404);
    expect(await denied.text()).not.toContain('PNG');
    expect((await other.request.get('/api/pdfs/00000000-0000-0000-0000-000000000000/thumbnail')).status()).toBe(404);
    expect(await summaries(other)).toEqual([]);
  } finally {
    await other.close();
  }
});
