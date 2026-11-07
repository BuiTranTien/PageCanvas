import { test, expect } from '@playwright/test';

function twoPagePdf() {
  const stream = (text) => {
    const content = `BT /F1 24 Tf 50 200 Td ${text} Tj ET\n`;
    return `<< /Length ${content.length} >>\nstream\n${content}endstream`;
  };
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    ...[6, 7].map((id) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 ${id === 6 ? 5 : 8} 0 R >> >> /Contents ${id} 0 R >>`),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    stream('(First page)'), stream('<65E5672C>'),
    '<< /Type /Font /Subtype /Type0 /BaseFont /HeiseiMin-W3 /Encoding /UniJIS-UCS2-H /DescendantFonts [9 0 R] >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HeiseiMin-W3 /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> >>',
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

async function authenticate(tab, email, action) {
  await tab.goto('/');
  await tab.getByLabel('Email').fill(email);
  await tab.getByLabel('Mật khẩu').fill('password-for-tests');
  await tab.getByRole('button', { name: action, exact: true }).click();
  await expect(tab.getByRole('heading', { name: 'Thư viện riêng' })).toBeVisible();
}

async function moveAndSync(page, button) {
  const synced = page.waitForResponse('**/activity');
  await page.getByRole('button', { name: button }).click();
  expect((await synced).ok()).toBe(true);
}

test('a reader can reopen and navigate a private PDF', async ({ page, browser }) => {
  await authenticate(page, 'owner@example.com', 'Tạo tài khoản');
  const file = { name: 'Private.pdf', mimeType: 'application/pdf', buffer: twoPagePdf() };
  await page.getByLabel('Chọn PDF').setInputFiles(file);
  await page.getByRole('button', { name: 'Tải lên' }).click();
  await expect(page.getByText('First page', { exact: true })).toBeVisible();
  await moveAndSync(page, 'Trang sau');
  await expect(page.getByText('日本', { exact: true })).toBeVisible();
  await moveAndSync(page, 'Trang trước');
  await expect(page.getByText('First page', { exact: true })).toBeVisible();
  const link = page.url();

  await page.getByRole('button', { name: 'Đăng xuất' }).click();
  await authenticate(page, 'owner@example.com', 'Đăng nhập');
  await page.getByRole('link', { name: 'Private.pdf' }).click();
  await expect(page.getByText('First page', { exact: true })).toBeVisible();
  await expect(page).toHaveURL(link);

  const other = await browser.newPage();
  try {
    await authenticate(other, 'other@example.com', 'Tạo tài khoản');
    await expect(other.getByRole('link', { name: 'Private.pdf' })).toHaveCount(0);
    await other.goto(link);
    await expect(other.getByRole('alert')).toHaveText('Không tìm thấy PDF.');
    const id = new URL(link).searchParams.get('pdf');
    expect((await other.request.get('/api/pdfs/' + id)).status()).toBe(404);
    const foreignSave = await other.request.post('/api/pdfs/' + id + '/save', {
      headers: { 'X-PageCanvas': '1' }, data: 'true',
    });
    expect(foreignSave.status()).toBe(404);
    await other.getByLabel('Chọn PDF').setInputFiles(file);
    await other.getByRole('button', { name: 'Tải lên' }).click();
    await expect(other.getByText('First page', { exact: true })).toBeVisible();
    await expect(other).not.toHaveURL(link);
  } finally {
    await other.close();
  }
});

test('reading activity resumes across sessions and can move backward', async ({ page, browser }) => {
  const email = 'resume@example.com';
  await authenticate(page, email, 'Tạo tài khoản');
  await page.getByLabel('Chọn PDF').setInputFiles({
    name: 'Resume.pdf', mimeType: 'application/pdf', buffer: twoPagePdf(),
  });
  await page.getByRole('button', { name: 'Tải lên' }).click();
  await expect(page.locator('#position')).toHaveText('1 / 2');
  const visit = page.locator('#copies time');
  await expect(visit).toHaveAttribute('datetime', /T/);
  const firstVisit = await visit.getAttribute('datetime');
  await moveAndSync(page, 'Trang sau');
  await expect(page.locator('#position')).toHaveText('2 / 2');

  const device = await browser.newPage();
  try {
    await authenticate(device, email, 'Đăng nhập');
    await expect(device.locator('#copies time')).toHaveAttribute('datetime', firstVisit);
    await device.getByRole('link', { name: 'Resume.pdf' }).click();
    await expect(device.locator('#position')).toHaveText('2 / 2');
    await expect(device.locator('#copies time')).not.toHaveAttribute('datetime', firstVisit);
    await moveAndSync(page, 'Trang trước');
    await expect(page.locator('#position')).toHaveText('1 / 2');

    // Hold the older forward move until the newer backward move is saved.
    const olderRequest = page.waitForRequest('**/activity');
    const olderResponse = page.waitForResponse('**/activity');
    const held = Promise.withResolvers();
    await page.route('**/activity', async (route) => {
      await held.promise;
      await route.continue();
    }, { times: 1 });
    try {
      await page.getByRole('button', { name: 'Trang sau' }).click();
      await olderRequest;
      await expect(page.locator('#position')).toHaveText('2 / 2');
      await moveAndSync(device, 'Trang trước');
      await expect(device.locator('#position')).toHaveText('1 / 2');
    } finally {
      held.resolve();
    }
    expect((await olderResponse).ok()).toBe(true);
    await page.reload();
    await expect(page.locator('#position')).toHaveText('1 / 2');
  } finally {
    await device.close();
  }
});

test('saved PDFs sync across sessions and identical uploads reuse the copy', async ({ page, browser }) => {
  const email = 'saved@example.com';
  const bytes = twoPagePdf();
  const uploadPdf = async (tab, name, buffer) => {
    await tab.getByLabel('Chọn PDF').setInputFiles({ name, mimeType: 'application/pdf', buffer });
    await tab.getByRole('button', { name: 'Tải lên' }).click();
    await expect(tab.getByRole('button', { name: 'Tải lên' })).toBeEnabled();
  };

  await authenticate(page, email, 'Tạo tài khoản');
  await uploadPdf(page, 'Original.pdf', bytes);
  await expect(page.locator('#position')).toHaveText('1 / 2');
  const originalUrl = page.url();
  const original = (tab) => tab.locator('#copies li').filter({ hasText: 'Original.pdf' });
  const saved = (tab) => tab.getByRole('region', { name: 'PDF đã lưu' });
  await original(page).getByRole('button', { name: 'Lưu PDF', exact: true }).click();
  await expect(saved(page).getByRole('link', { name: 'Original.pdf' })).toBeVisible();
  await moveAndSync(page, 'Trang sau');

  const device = await browser.newPage();
  try {
    await authenticate(device, email, 'Đăng nhập');
    await expect(saved(device).getByRole('link', { name: 'Original.pdf' })).toBeVisible();
    const time = original(device).locator('time');
    const previousVisit = await time.getAttribute('datetime');
    await uploadPdf(device, 'Renamed.pdf', bytes);
    await expect(device).toHaveURL(originalUrl);
    await expect(device.locator('#position')).toHaveText('2 / 2');
    await expect(time).not.toHaveAttribute('datetime', previousVisit);
    await expect(device.locator('#copies li')).toHaveCount(1);
    await expect(saved(device).getByRole('link', { name: 'Original.pdf' })).toBeVisible();

    const lastVisit = await time.getAttribute('datetime');
    await original(device).getByRole('button', { name: 'Bỏ lưu PDF', exact: true }).click();
    await expect(saved(device).getByRole('link')).toHaveCount(0);
    await page.goto('/');
    await expect(original(page).locator('time')).toHaveAttribute('datetime', lastVisit);
    await expect(saved(page).getByRole('link')).toHaveCount(0);
    await original(page).getByRole('link').click();
    await expect(page.locator('#position')).toHaveText('2 / 2');

    await uploadPdf(page, 'Original.pdf', Buffer.concat([bytes, Buffer.from('\n')]));
    await expect(page).not.toHaveURL(originalUrl);
    await expect(page.locator('#copies li')).toHaveCount(2);
    await expect(page.locator('#position')).toHaveText('1 / 2');
    await expect(saved(page).getByRole('link')).toHaveCount(0);
  } finally {
    await device.close();
  }
});

test('clearing reading history retains the saved PDF and reopens at page one', async ({ page }) => {
  await authenticate(page, 'clear@example.com', 'Tạo tài khoản');
  await page.getByLabel('Chọn PDF').setInputFiles({ name: 'Clear.pdf', mimeType: 'application/pdf', buffer: twoPagePdf() });
  await page.getByRole('button', { name: 'Tải lên' }).click();
  await expect(page.locator('#position')).toHaveText('1 / 2');
  const row = page.locator('#copies li').filter({ hasText: 'Clear.pdf' });
  await row.getByRole('button', { name: 'Lưu PDF', exact: true }).click();
  await moveAndSync(page, 'Trang sau');
  await expect(row.locator('time')).toBeVisible();
  await row.getByRole('button', { name: 'Xóa lịch sử đọc', exact: true }).click();
  await expect(row.locator('time')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'PDF đã lưu' }).getByRole('link', { name: 'Clear.pdf' })).toBeVisible();
  await page.goto('/');
  await expect(row.locator('time')).toHaveCount(0);
  await row.getByRole('link').click();
  await expect(page.locator('#position')).toHaveText('1 / 2');
  await expect(row.locator('time')).toBeVisible();
});

test('a reconnecting reader cannot restore cleared history', async ({ page, browser }) => {
  await authenticate(page, 'stale-clear@example.com', 'Tạo tài khoản');
  await page.getByLabel('Chọn PDF').setInputFiles({ name: 'Stale.pdf', mimeType: 'application/pdf', buffer: twoPagePdf() });
  await page.getByRole('button', { name: 'Tải lên' }).click();
  await expect(page.locator('#copies time')).toBeVisible();
  const url = page.url();
  const device = await browser.newPage();
  const held = Promise.withResolvers();
  const pending = [];
  try {
    await authenticate(device, 'stale-clear@example.com', 'Đăng nhập');
    await device.route('**/activity', async (route) => {
      pending.push(route.request().postDataJSON());
      await held.promise;
      await route.continue();
    });
    await device.goto(url);
    await expect.poll(() => pending.length).toBe(1);
    await device.getByRole('button', { name: 'Trang sau' }).click();
    await expect.poll(() => pending.length).toBe(2);
    await page.getByRole('button', { name: 'Xóa lịch sử đọc' }).click();
    await expect(page.locator('#copies time')).toHaveCount(0);
    const responses = [];
    device.on('response', (response) => { if (response.url().endsWith('/activity')) responses.push(response); });
    held.resolve();
    await expect.poll(() => responses.length).toBe(2);
    await page.goto('/');
    await expect(page.locator('#copies time')).toHaveCount(0);
    await page.locator('#copies').getByRole('link', { name: 'Stale.pdf' }).click();
    await expect(page.locator('#position')).toHaveText('1 / 2');
    await expect(page.locator('#copies time')).toBeVisible();
  } finally {
    held.resolve();
    await device.close();
  }
});

test('reader confirms deletion and reupload creates a fresh private copy', async ({ page, browser }) => {
  await authenticate(page, 'delete@example.com', 'Tạo tài khoản');
  const file = { name: 'Delete.pdf', mimeType: 'application/pdf', buffer: twoPagePdf() };
  await page.getByLabel('Chọn PDF').setInputFiles(file);
  await page.getByRole('button', { name: 'Tải lên' }).click();
  await expect(page.locator('#copies time')).toBeVisible();
  const oldUrl = page.url();
  const oldId = new URL(oldUrl).searchParams.get('pdf');
  await page.getByRole('button', { name: 'Lưu PDF', exact: true }).click();
  await moveAndSync(page, 'Trang sau');
  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('ảnh minh họa');
    expect(dialog.message()).toContain('Delete.pdf');
    await dialog.dismiss();
  });
  await page.getByRole('button', { name: 'Xóa PDF', exact: true }).click();
  await expect(page.locator('#copies li')).toHaveCount(1);
  const device = await browser.newPage();
  const held = Promise.withResolvers();
  try {
    await authenticate(device, 'delete@example.com', 'Đăng nhập');
    await device.goto(oldUrl);
    await expect(device.locator('#position')).toHaveText('2 / 2');
    const pending = device.waitForRequest('**/activity');
    await device.route('**/activity', async (route) => { await held.promise; await route.continue(); });
    await device.getByRole('button', { name: 'Trang trước' }).click();
    await pending;
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Xóa PDF', exact: true }).click();
    await expect(page.locator('#copies li')).toHaveCount(0);
    await expect(page.locator('#saved-copies li')).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Trình đọc PDF' })).toBeHidden();
    await page.getByLabel('Chọn PDF').setInputFiles(file);
    await page.getByRole('button', { name: 'Tải lên' }).click();
    await expect(page.locator('#position')).toHaveText('1 / 2');
    await expect(page).not.toHaveURL(oldUrl);
    await expect(page.getByRole('button', { name: 'Lưu PDF', exact: true })).toBeVisible();
    const stale = device.waitForResponse('**/activity');
    held.resolve();
    expect((await stale).status()).toBe(404);
    expect((await page.request.get('/api/pdfs/' + oldId)).status()).toBe(404);
    await page.reload();
    await expect(page.locator('#position')).toHaveText('1 / 2');
    await expect(page.locator('#copies li')).toHaveCount(1);
  } finally { held.resolve(); await device.close(); }
});

test('PDF decoder resources are served with browser-compatible content types', async ({ request }) => {
  const script = await request.get('/pdf-resources/wasm/openjpeg_nowasm_fallback.js');
  expect(script.ok()).toBe(true);
  expect(script.headers()['content-type']).toBe('text/javascript');
  const wasm = await request.get('/pdf-resources/wasm/openjpeg.wasm');
  expect(wasm.ok()).toBe(true);
  expect(wasm.headers()['content-type']).toBe('application/wasm');
});
