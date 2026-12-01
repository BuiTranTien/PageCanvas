import { test, expect } from '@playwright/test';
import { longWait, pdfWithPages, unreadablePdf, uploadWithApi } from './pdf-fixtures.js';
import { controlledProvider, ownServer } from './test-servers.js';

// One reader's whole journey through the real server: slow metadata extraction, a controlled
// illustration provider, a second signed-in session, an expired session, deletion and sign-out.
// The main path is driven from the keyboard, checking where focus lands at each step.
const port = Number(process.env.PAGECANVAS_JOURNEY_TEST_PORT || 4195);
const providerPort = Number(process.env.PAGECANVAS_JOURNEY_PROVIDER_PORT || 4196);
test.use({ baseURL: 'http://127.0.0.1:' + port });

let provider;
let server;
test.beforeAll(async () => {
  provider = await controlledProvider(providerPort);
  server = await ownServer({ port, providerPort, env: { PAGECANVAS_METADATA_DELAY_MS: '1500' } });
});
test.afterAll(async () => {
  await server?.discard();
  await provider?.close();
});

const email = 'journey@example.com';
const password = 'password-for-tests';
const panel = (page) => page.getByRole('region', { name: 'Minh họa' });
const position = (page) => page.locator('#position');

async function press(page, key, focused) {
  await page.keyboard.press(key);
  if (focused) await expect(focused).toBeFocused();
}

async function signIn(page) {
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Mật khẩu').fill(password);
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
}

test('a reader completes the whole journey across sessions with the real server', async ({ page, browser }) => {
  test.setTimeout(120_000);

  // Welcome: register from the keyboard alone.
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'PageCanvas' })).toBeFocused();
  await press(page, 'Tab', page.getByLabel('Email'));
  await page.keyboard.type(email);
  await press(page, 'Tab', page.getByLabel('Mật khẩu'));
  await page.keyboard.type(password);
  await press(page, 'Tab', page.getByRole('button', { name: 'Đăng nhập', exact: true }));
  await press(page, 'Tab', page.getByRole('button', { name: 'Tạo tài khoản', exact: true }));
  await press(page, 'Enter', page.getByRole('heading', { name: 'Thư viện riêng' }));
  await expect(page).toHaveURL('/library');

  // Upload: success is reported once stored, and reading waits for an explicit Read.
  await page.getByLabel('Chọn PDF').setInputFiles({ name: 'Fox story.pdf', mimeType: 'application/pdf', buffer: pdfWithPages(3, 'A fox in the forest') });
  await page.getByRole('button', { name: 'Tải lên' }).focus();
  await press(page, 'Enter');
  const uploaded = page.getByRole('status', { name: 'Kết quả tải lên' });
  await expect(uploaded).toContainText('Đã tải PDF lên.');
  await expect(page).toHaveURL('/library');
  const story = page.locator('#copies li').filter({ hasText: 'Fox story.pdf' });
  await expect(story).toContainText('Đang tạo ảnh xem trước và đếm trang…');
  // A copy whose metadata cannot be extracted shows an honest placeholder and an explicit retry.
  await uploadWithApi(page, 'Broken.pdf', unreadablePdf());

  // Read before the slow metadata finishes; illustrations do not block the PDF.
  await uploaded.getByRole('link', { name: 'Đọc' }).focus();
  await press(page, 'Enter', page.getByRole('heading', { name: 'Trình đọc PDF' }));
  await expect(position(page)).toHaveText('1 / 3');
  await expect(page.getByText('A fox in the forest page 1', { exact: true })).toBeVisible();
  await expect(panel(page)).toContainText('Đang tạo minh họa…');
  await provider.release('image', 'ok');
  await expect(panel(page).getByRole('img', { name: 'Minh họa cho trang 1' })).toBeVisible();

  // Zoom and page entry from the keyboard.
  await page.getByRole('button', { name: 'Phóng to' }).focus();
  await press(page, 'Enter');
  await expect(page.getByRole('button', { name: 'Vừa chiều rộng' })).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('textbox', { name: 'Đến trang' }).focus();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('3');
  const synced = page.waitForResponse((response) => response.url().endsWith('/activity')
    && response.request().postDataJSON()?.page === 3);
  await press(page, 'Enter');
  await expect(position(page)).toHaveText('3 / 3');
  await synced;
  await provider.release('image', 'ok');
  await expect(panel(page).getByRole('img', { name: 'Minh họa cho trang 3' })).toBeVisible();

  // Library: metadata has arrived, and Continue reading shows the position.
  await page.getByRole('button', { name: 'Thư viện', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Thư viện riêng' })).toBeFocused();
  await expect(story.getByRole('img', { name: /Ảnh xem trước trang đầu/ })).toBeVisible(longWait);
  await expect(page.locator('#continue-reading li').filter({ hasText: 'Fox story.pdf' })).toContainText('Trang 3/3 (100%)');
  const broken = page.locator('#copies li').filter({ hasText: 'Broken.pdf' });
  await expect(broken).toContainText('Không thể tạo ảnh xem trước hoặc đếm trang.', longWait);
  await expect(broken.getByRole('button', { name: /Thử lại ảnh xem trước/ })).toBeVisible();

  // A second session sees the same library and position, reuses saved illustrations, and moves back.
  const other = await browser.newContext({ baseURL: server.url });
  const second = await other.newPage();
  try {
    await second.goto('/');
    await signIn(second);
    const resume = second.locator('#continue-reading').getByRole('link', { name: 'Fox story.pdf' });
    await expect(resume).toBeVisible();
    const generated = provider.imageRequests;
    await resume.click();
    await expect(position(second)).toHaveText('3 / 3');
    await expect(panel(second).getByRole('img', { name: 'Minh họa cho trang 3' })).toBeVisible();
    expect(provider.imageRequests).toBe(generated);
    const movedBack = second.waitForResponse((response) => response.url().endsWith('/activity')
      && response.request().postDataJSON()?.page === 2);
    await second.getByRole('button', { name: 'Trang trước' }).click();
    await movedBack;
    await provider.release('image', 'ok');

    // The first session expires on the server while the browser still sends its cookie: private
    // content disappears, and signing in returns to the requested reader at the newest position
    // from the other session, which keeps working.
    const cookie = (await page.context().cookies()).find((entry) => entry.name === 'session');
    server.expireSession(cookie.value);
    await page.locator('#continue-reading').getByRole('link', { name: 'Fox story.pdf' }).click();
    await expect(page.getByRole('alert')).toHaveText('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
    await expect(page.getByRole('heading', { name: 'PageCanvas' })).toBeFocused();
    await expect(page.locator('#copies, #reader')).toHaveCount(0);
    expect((await second.request.get('/api/session')).status()).toBe(200);
    await signIn(page);
    await expect(page.getByRole('heading', { name: 'Trình đọc PDF' })).toBeFocused();
    await expect(position(page)).toHaveText('2 / 3');

    // Delete from the reader's secondary menu, entirely from the keyboard.
    const menu = page.getByRole('button', { name: /^Tùy chọn khác/ });
    await menu.focus();
    await press(page, 'Enter', menu);
    await press(page, 'Tab', page.getByRole('button', { name: 'Xóa lịch sử đọc', exact: true }));
    await press(page, 'Tab', page.getByRole('button', { name: 'Xóa PDF', exact: true }));
    await press(page, 'Enter', page.getByRole('dialog').getByRole('button', { name: 'Hủy' }));
    await expect(page.getByRole('dialog')).toContainText('Fox story.pdf');
    await press(page, 'Tab', page.getByRole('dialog').getByRole('button', { name: 'Xóa PDF' }));
    await press(page, 'Enter', page.getByRole('heading', { name: 'Thư viện riêng' }));
    await expect(page).toHaveURL('/library');
    await expect(story).toHaveCount(0);
    await expect(broken).toHaveCount(1);

    // The other session, still reading the deleted copy, recovers to its library.
    await second.getByRole('button', { name: 'Trang sau' }).click();
    await expect(second).toHaveURL('/library');
    await expect(second.getByRole('alert')).toHaveText('Tài liệu này không khả dụng');
    await expect(second.locator('#copies li').filter({ hasText: 'Fox story.pdf' })).toHaveCount(0);
  } finally {
    await other.close();
  }

  // Signing out hides private content, including after navigating back to the library.
  await page.getByRole('button', { name: 'Đăng xuất' }).click();
  await expect(page.getByRole('heading', { name: 'PageCanvas' })).toBeFocused();
  await expect(page.locator('#copies')).toHaveCount(0);
  await page.goto('/library');
  await expect(page.getByLabel('Email')).toBeVisible();
  await expect(page.locator('#copies')).toHaveCount(0);
});
