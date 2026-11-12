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

async function readUpload(page) {
  await page.getByRole('link', { name: 'Đọc', exact: true }).click();
}

async function library(page) {
  await page.getByRole('button', { name: 'Thư viện', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Thư viện riêng' })).toBeVisible();
}

async function moveAndSync(page, button) {
  const synced = page.waitForResponse((response) =>
    response.url().endsWith('/activity') && Number.isInteger(response.request().postDataJSON()?.page));
  await page.getByRole('button', { name: button }).click();
  expect((await synced).ok()).toBe(true);
}

test('a reader can reopen and navigate a private PDF', async ({ page, browser }) => {
  await authenticate(page, 'owner@example.com', 'Tạo tài khoản');
  const file = { name: 'Private.pdf', mimeType: 'application/pdf', buffer: twoPagePdf() };
  await page.getByLabel('Chọn PDF').setInputFiles(file);
  await page.getByRole('button', { name: 'Tải lên' }).click();
  await readUpload(page);
  await expect(page.getByText('First page', { exact: true })).toBeVisible();
  await moveAndSync(page, 'Trang sau');
  await expect(page.getByText('日本', { exact: true })).toBeVisible();
  await moveAndSync(page, 'Trang trước');
  await expect(page.getByText('First page', { exact: true })).toBeVisible();
  const link = page.url();

  await page.getByRole('button', { name: 'Đăng xuất' }).click();
  await expect(page.getByLabel('Email')).toBeVisible();
  await authenticate(page, 'owner@example.com', 'Đăng nhập');
  await page.getByRole('link', { name: 'Private.pdf' }).click();
  await expect(page.getByText('First page', { exact: true })).toBeVisible();
  await expect(page).toHaveURL(link);

  const other = await browser.newPage();
  try {
    await authenticate(other, 'other@example.com', 'Tạo tài khoản');
    await expect(other.getByRole('link', { name: 'Private.pdf' })).toHaveCount(0);
    await other.goto(link);
    await expect(other.getByRole('alert')).toHaveText('Tài liệu này không khả dụng');
    const id = new URL(link).pathname.split('/').at(-1);
    expect((await other.request.get('/api/pdfs/' + id)).status()).toBe(404);
    const foreignSave = await other.request.post('/api/pdfs/' + id + '/save', {
      headers: { 'X-PageCanvas': '1' }, data: 'true',
    });
    expect(foreignSave.status()).toBe(404);
    await other.getByLabel('Chọn PDF').setInputFiles(file);
    await other.getByRole('button', { name: 'Tải lên' }).click();
    await readUpload(other);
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
  await readUpload(page);
  await expect(page.locator('#position')).toHaveText('1 / 2');
  await library(page);
  const visit = page.locator('#copies time');
  await expect(visit).toHaveAttribute('datetime', /T/);
  await page.locator('#copies').getByRole('link', { name: 'Resume.pdf' }).click();
  await moveAndSync(page, 'Trang sau');
  await expect(page.locator('#position')).toHaveText('2 / 2');

  const device = await browser.newPage();
  try {
    await authenticate(device, email, 'Đăng nhập');
    await expect(device.locator('#copies time')).toHaveAttribute('datetime', /T/);
    await device.getByRole('link', { name: 'Resume.pdf' }).click();
    await expect(device.locator('#position')).toHaveText('2 / 2');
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
  await readUpload(page);
  await expect(page.locator('#position')).toHaveText('1 / 2');
  const originalUrl = page.url();
  const original = (tab) => tab.locator('#copies li').filter({ hasText: 'Original.pdf' });
  const saved = (tab) => tab.getByRole('region', { name: 'PDF đã lưu' });
  await library(page);
  await original(page).getByRole('button', { name: 'Lưu PDF', exact: true }).click();
  await expect(saved(page).getByRole('link', { name: 'Original.pdf' })).toBeVisible();
  await original(page).getByRole('link').click();
  await moveAndSync(page, 'Trang sau');

  const device = await browser.newPage();
  try {
    await authenticate(device, email, 'Đăng nhập');
    await expect(saved(device).getByRole('link', { name: 'Original.pdf' })).toBeVisible();
    const time = original(device).locator('time');
    const previousVisit = await time.getAttribute('datetime');
    await uploadPdf(device, 'Renamed.pdf', bytes);
    await expect(device.getByRole('status', { name: 'Kết quả tải lên' })).toContainText('PDF này đã có trong thư viện.');
    await expect(time).toHaveAttribute('datetime', previousVisit);
    await readUpload(device);
    await expect(device).toHaveURL(originalUrl);
    await expect(device.locator('#position')).toHaveText('2 / 2');
    await library(device);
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

    await library(page);
    await uploadPdf(page, 'Original.pdf', Buffer.concat([bytes, Buffer.from('\n')]));
    await expect(page.locator('#copies li')).toHaveCount(2);
    await expect(saved(page).getByRole('link')).toHaveCount(0);
    await readUpload(page);
    await expect(page).not.toHaveURL(originalUrl);
    await expect(page.locator('#position')).toHaveText('1 / 2');
  } finally {
    await device.close();
  }
});

test('clearing reading history retains the saved PDF and reopens at page one', async ({ page }) => {
  await authenticate(page, 'clear@example.com', 'Tạo tài khoản');
  await page.getByLabel('Chọn PDF').setInputFiles({ name: 'Clear.pdf', mimeType: 'application/pdf', buffer: twoPagePdf() });
  await page.getByRole('button', { name: 'Tải lên' }).click();
  await readUpload(page);
  await expect(page.locator('#position')).toHaveText('1 / 2');
  await library(page);
  const row = page.locator('#copies li').filter({ hasText: 'Clear.pdf' });
  await row.getByRole('button', { name: 'Lưu PDF', exact: true }).click();
  await expect(page.getByRole('region', { name: 'PDF đã lưu' }).getByRole('link')).toBeVisible();
  await row.getByRole('link').click();
  await moveAndSync(page, 'Trang sau');
  await library(page);
  await expect(row.locator('time')).toBeVisible();
  page.once('dialog', (dialog) => dialog.accept());
  await row.getByRole('button', { name: 'Xóa lịch sử đọc', exact: true }).click();
  await expect(row.locator('time')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'PDF đã lưu' }).getByRole('link', { name: 'Clear.pdf' })).toBeVisible();
  await page.goto('/');
  await expect(row.locator('time')).toHaveCount(0);
  await row.getByRole('link').click();
  await expect(page.locator('#position')).toHaveText('1 / 2');
  await library(page);
  await expect(row.locator('time')).toBeVisible();
});

test('a reconnecting reader cannot restore cleared history', async ({ page, browser }) => {
  await authenticate(page, 'stale-clear@example.com', 'Tạo tài khoản');
  await page.getByLabel('Chọn PDF').setInputFiles({ name: 'Stale.pdf', mimeType: 'application/pdf', buffer: twoPagePdf() });
  await page.getByRole('button', { name: 'Tải lên' }).click();
  await readUpload(page);
  await expect(page.locator('#position')).toHaveText('1 / 2');
  const url = page.url();
  await library(page);
  await expect(page.locator('#copies time')).toBeVisible();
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
    page.once('dialog', (dialog) => dialog.accept());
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
    await library(page);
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
  await readUpload(page);
  await expect(page.locator('#position')).toHaveText('1 / 2');
  const oldUrl = page.url();
  const oldId = new URL(oldUrl).pathname.split('/').at(-1);
  await library(page);
  await page.getByRole('button', { name: 'Lưu PDF', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Bỏ lưu PDF', exact: true })).toBeVisible();
  await page.locator('#copies').getByRole('link').click();
  await moveAndSync(page, 'Trang sau');
  await library(page);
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
    await readUpload(page);
    await expect(page.locator('#position')).toHaveText('1 / 2');
    await expect(page).not.toHaveURL(oldUrl);
    const stale = device.waitForResponse('**/activity');
    held.resolve();
    expect((await stale).status()).toBe(404);
    expect((await page.request.get('/api/pdfs/' + oldId)).status()).toBe(404);
    await page.reload();
    await expect(page.locator('#position')).toHaveText('1 / 2');
    await library(page);
    await expect(page.locator('#copies li')).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Lưu PDF', exact: true })).toBeVisible();
  } finally { held.resolve(); await device.close(); }
});

test('PDF decoder resources are served with browser-compatible content types', async ({ request }) => {
  expect((await request.get('/assets/missing.js')).status()).toBe(404);
  expect((await request.get('/api/pdfs')).status()).toBe(401);
  const script = await request.get('/pdf-resources/wasm/openjpeg_nowasm_fallback.js');
  expect(script.ok()).toBe(true);
  expect(script.headers()['content-type']).toBe('text/javascript');
  const wasm = await request.get('/pdf-resources/wasm/openjpeg.wasm');
  expect(wasm.ok()).toBe(true);
  expect(wasm.headers()['content-type']).toBe('application/wasm');
});
test('upload stays in the library until Read and Back returns there', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await authenticate(page, 'navigation@example.com', 'Tạo tài khoản');
  await page.getByLabel('Chọn PDF').setInputFiles({ name: 'Navigation.pdf', mimeType: 'application/pdf', buffer: twoPagePdf() });
  await page.getByRole('button', { name: 'Tải lên' }).click();
  await expect(page.getByRole('status', { name: 'Kết quả tải lên' })).toContainText('Đã tải PDF lên');
  await expect(page).toHaveURL(/\/library$/);
  await expect(page.locator('#copies').getByRole('link', { name: 'Navigation.pdf' })).toBeVisible();
  await expect(page.locator('#copies time')).toHaveCount(0);
  await page.getByRole('link', { name: 'Đọc', exact: true }).click();
  await expect(page).toHaveURL(/\/read\/[\da-f-]+$/);
  await expect(page.getByText('First page', { exact: true })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Thư viện riêng' })).toBeFocused();
});

test('legacy destinations survive login and direct destinations recheck ownership after registration', async ({ page, browser }) => {
  await authenticate(page, 'direct-owner@example.com', 'Tạo tài khoản');
  await page.getByLabel('Chọn PDF').setInputFiles({ name: 'Direct.pdf', mimeType: 'application/pdf', buffer: twoPagePdf() });
  await page.getByRole('button', { name: 'Tải lên' }).click();
  const route = await page.getByRole('link', { name: 'Đọc', exact: true }).getAttribute('href');

  const guest = await browser.newPage();
  try {
    await guest.goto('/?pdf=' + route.split('/').at(-1));
    await expect(guest).toHaveURL(new RegExp(route + '$'));
    await guest.getByLabel('Email').fill('direct-owner@example.com');
    await guest.getByLabel('Mật khẩu').fill('password-for-tests');
    await guest.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
    await expect(guest.getByText('First page', { exact: true })).toBeVisible();
    await guest.reload();
    await expect(guest.getByRole('heading', { name: 'Trình đọc PDF' })).toBeFocused();
    await guest.getByRole('button', { name: 'Đăng xuất' }).click();
    await expect(guest.getByLabel('Email')).toBeVisible();

    await guest.goto(route);
    await guest.getByLabel('Email').fill('direct-guest@example.com');
    await guest.getByLabel('Mật khẩu').fill('password-for-tests');
    await guest.getByRole('button', { name: 'Tạo tài khoản' }).click();
    await expect(guest).toHaveURL(/\/library$/);
    await expect(guest.getByRole('alert')).toHaveText('Tài liệu này không khả dụng');
    await guest.goto('/read/not-an-id');
    await expect(guest).toHaveURL(/\/library$/);
    await expect(guest.getByRole('alert')).toHaveText('Tài liệu này không khả dụng');
  } finally {
    await guest.close();
  }
});

test('a late upload response leaves the active reader in place', async ({ page }) => {
  await authenticate(page, 'late-upload@example.com', 'Tạo tài khoản');
  const upload = async (name, buffer) => {
    await page.getByLabel('Chọn PDF').setInputFiles({ name, mimeType: 'application/pdf', buffer });
    await page.getByRole('button', { name: 'Tải lên' }).click();
  };
  await upload('Existing.pdf', twoPagePdf());
  await expect(page.locator('#copies').getByRole('link', { name: 'Existing.pdf' })).toBeVisible();
  const stored = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route('**/api/pdfs?name=Late.pdf', async (route) => {
    const response = await route.fetch();
    stored.resolve(response.ok());
    await release.promise;
    await route.fulfill({ response });
  });
  try {
    await upload('Late.pdf', Buffer.concat([twoPagePdf(), Buffer.from('\n')]));
    expect(await stored.promise).toBe(true);
    await page.locator('#copies').getByRole('link', { name: 'Existing.pdf' }).click();
    await expect(page.getByText('First page', { exact: true })).toBeVisible();
    const destination = page.url();
    const finished = page.waitForResponse('**/api/pdfs?name=Late.pdf');
    release.resolve();
    expect((await finished).ok()).toBe(true);
    await expect(page).toHaveURL(destination);
    await library(page);
    await expect(page.locator('#copies').getByRole('link', { name: 'Late.pdf' })).toBeVisible();
  } finally {
    release.resolve();
  }
});

test('an expired reader session restores the saved position after sign-in', async ({ page }) => {
  const email = 'expired-reader@example.com';
  await authenticate(page, email, 'Tạo tài khoản');
  await page.getByLabel('Chọn PDF').setInputFiles({ name: 'Expiry.pdf', mimeType: 'application/pdf', buffer: twoPagePdf() });
  await page.getByRole('button', { name: 'Tải lên' }).click();
  await readUpload(page);
  await moveAndSync(page, 'Trang sau');
  await expect(page.locator('#position')).toHaveText('2 / 2');
  await expect(page.getByRole('region', { name: 'Minh họa' })).toContainText(/không có đủ văn bản|Không thể tạo minh họa/);
  const readerUrl = page.url();
  await page.context().clearCookies();
  await page.getByRole('button', { name: 'Trang trước' }).click();
  await expect(page.getByRole('region', { name: 'Trình đọc PDF' })).toHaveCount(0);
  await expect(page).toHaveURL(readerUrl);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Mật khẩu').fill('password-for-tests');
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await expect(page.locator('#position')).toHaveText('2 / 2');
  await library(page);
  await page.getByRole('button', { name: 'Đăng xuất' }).click();
  await expect(page.getByLabel('Email')).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(readerUrl);
  await expect(page.getByLabel('Email')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Trình đọc PDF' })).toHaveCount(0);
});
