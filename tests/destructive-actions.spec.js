import { test, expect } from '@playwright/test';
import { authenticate, card, confirmDocumentAction, pdfWithPages, post, summaries, uploadWithApi } from './pdf-fixtures.js';

const menuToggle = (scope) => scope.getByRole('button', { name: /^Tùy chọn khác/ });
const dialog = (page) => page.getByRole('dialog');

// Records every destructive request the page sends.
function watchDestructive(page) {
  const sent = [];
  page.on('request', (request) => {
    const match = new URL(request.url()).pathname.match(/\/(delete|clear-history)$/);
    if (match) sent.push(match[1]);
  });
  return sent;
}

// Opens a two-page copy in the reader at page 2 and saves it, so history and save status both exist.
async function readingCopy(page, email, name = 'Keep.pdf') {
  await authenticate(page, email);
  const id = await uploadWithApi(page, name, pdfWithPages(2, 'Keep'));
  await post(page, id, 'save', 'true');
  await page.goto('/read/' + id);
  await expect(page.locator('#position')).toHaveText('1 / 2');
  const synced = page.waitForResponse((response) => response.url().endsWith('/activity')
    && response.request().postDataJSON()?.page === 2);
  await page.getByRole('button', { name: 'Trang sau' }).click();
  await synced;
  return id;
}

const summary = async (page, id) => (await summaries(page)).find((copy) => copy.id === id);

test('the reader keeps destructive actions in a secondary menu and cancelling changes nothing', async ({ page }) => {
  const sent = watchDestructive(page);
  const id = await readingCopy(page, 'cancel@example.com');
  const pageControls = page.getByRole('navigation', { name: 'Chuyển trang PDF' });
  await expect(pageControls.getByRole('button', { name: /Xóa/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Xóa PDF' })).toHaveCount(0);

  const toggle = menuToggle(page);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await page.getByRole('button', { name: 'Xóa PDF', exact: true }).click();
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page)).toHaveAccessibleName('Xóa PDF?');
  for (const scope of ['Keep.pdf', 'trạng thái lưu', 'lịch sử đọc', 'tất cả ảnh minh họa']) {
    await expect(dialog(page)).toContainText(scope);
  }
  await dialog(page).getByRole('button', { name: 'Hủy' }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(toggle).toBeFocused();

  await toggle.click();
  await page.getByRole('button', { name: 'Xóa lịch sử đọc', exact: true }).click();
  await expect(dialog(page)).toHaveAccessibleName('Xóa lịch sử đọc?');
  await expect(dialog(page)).toContainText('Keep.pdf');
  await expect(dialog(page)).toContainText('PDF, trạng thái lưu và ảnh minh họa vẫn được giữ lại');
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(toggle).toBeFocused();

  expect(sent).toEqual([]);
  await expect(page.locator('#position')).toHaveText('2 / 2');
  const kept = await summary(page, id);
  expect(Boolean(kept.saved)).toBe(true);
  expect(kept.position).toBe(2);
});

test('dialogs hold keyboard focus, start on Cancel and the menu closes with Escape', async ({ page }) => {
  await readingCopy(page, 'keyboard@example.com');
  const toggle = menuToggle(page);
  await toggle.focus();
  await page.keyboard.press('Enter');
  const clear = page.getByRole('button', { name: 'Xóa lịch sử đọc', exact: true });
  await expect(clear).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(clear).toHaveCount(0);
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');

  await page.keyboard.press('Enter');
  await clear.focus();
  await page.keyboard.press('Enter');
  const cancel = dialog(page).getByRole('button', { name: 'Hủy' });
  const confirm = dialog(page).getByRole('button', { name: 'Xóa lịch sử đọc' });
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(confirm).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(confirm).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(toggle).toBeFocused();
});

test('clearing history in the reader keeps the PDF and save status and returns to the library', async ({ page }) => {
  const id = await readingCopy(page, 'clear-reader@example.com');
  await confirmDocumentAction(page, 'Xóa lịch sử đọc');

  await expect(page).toHaveURL('/library');
  await expect(page.getByRole('heading', { name: 'Thư viện riêng' })).toBeFocused();
  const kept = card(page, 'Keep.pdf');
  await expect(kept).toHaveCount(1);
  await expect(kept.locator('time')).toHaveCount(0);
  await expect(page.locator('#continue-reading li')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'PDF đã lưu' }).getByRole('link', { name: 'Keep.pdf' })).toBeVisible();
  const cleared = await summary(page, id);
  expect(Boolean(cleared.saved)).toBe(true);
  expect(cleared.position ?? null).toBeNull();
  expect(cleared.lastOpened ?? null).toBeNull();

  // The reader left before it could record anything; the next opening starts on page one.
  await kept.getByRole('link', { name: 'Keep.pdf' }).click();
  await expect(page.locator('#position')).toHaveText('1 / 2');
});

test('deleting in the reader removes the whole copy and returns to the library', async ({ page }) => {
  const id = await readingCopy(page, 'delete-reader@example.com');
  await confirmDocumentAction(page, 'Xóa PDF');

  await expect(page).toHaveURL('/library');
  await expect(page.getByRole('heading', { name: 'Thư viện riêng' })).toBeFocused();
  await expect(page.locator('#copies li')).toHaveCount(0);
  await expect(page.locator('#saved-copies li')).toHaveCount(0);
  expect((await page.request.get('/api/pdfs/' + id)).status()).toBe(404);
  expect(await summaries(page)).toEqual([]);
});

test('a failed request keeps the dialog open with a retryable error and is never resent on its own', async ({ page }) => {
  const sent = watchDestructive(page);
  const id = await readingCopy(page, 'retry-delete@example.com');
  await page.route(`**/api/pdfs/${id}/delete`, (route) => route.fulfill({
    status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Máy chủ tạm thời không khả dụng.' }),
  }), { times: 1 });
  await menuToggle(page).click();
  await page.getByRole('button', { name: 'Xóa PDF', exact: true }).click();
  const confirm = dialog(page).getByRole('button', { name: 'Xóa PDF' });
  await confirm.click();
  await expect(dialog(page).getByRole('alert')).toHaveText('Máy chủ tạm thời không khả dụng.');
  await expect(dialog(page)).toBeVisible();
  // Keyboard focus returns to the action that can be tried again.
  await expect(confirm).toBeFocused();
  await expect(page).toHaveURL('/read/' + id);
  expect(sent).toEqual(['delete']);

  await confirm.click();
  await expect(page).toHaveURL('/library');
  expect(sent).toEqual(['delete', 'delete']);
  expect(await summaries(page)).toEqual([]);
});

test('Escape cannot cancel a running request and a lost deletion response still ends deleted', async ({ page }) => {
  const sent = watchDestructive(page);
  const id = await readingCopy(page, 'lost-delete@example.com');
  // The server deletes the copy, but its answer never reaches the reader.
  let release;
  const released = new Promise((resolve) => { release = resolve; });
  await page.route(`**/api/pdfs/${id}/delete`, async (route) => {
    await route.fetch();
    await released;
    await route.abort();
  }, { times: 1 });
  await menuToggle(page).click();
  await page.getByRole('button', { name: 'Xóa PDF', exact: true }).click();
  const confirm = dialog(page).getByRole('button', { name: 'Xóa PDF' });
  await confirm.click();
  await expect(confirm).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeVisible();
  release();
  await expect(dialog(page).getByRole('alert')).toHaveText('Không thể kết nối. Vui lòng thử lại.');

  // Retrying finds the copy already gone, which is the outcome the reader asked for.
  await confirm.click();
  await expect(page).toHaveURL('/library');
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(sent).toEqual(['delete', 'delete']);
  expect(await summaries(page)).toEqual([]);
});

test('the menu closes when focus or a pointer leaves it', async ({ page }) => {
  await readingCopy(page, 'menu-close@example.com');
  const toggle = menuToggle(page);
  const item = page.getByRole('button', { name: 'Xóa PDF', exact: true });
  await toggle.click();
  await expect(item).toBeVisible();
  await page.getByRole('heading', { name: 'Trình đọc PDF' }).click();
  await expect(item).toHaveCount(0);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');

  await toggle.click();
  await page.getByRole('button', { name: 'Xóa lịch sử đọc', exact: true }).focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(item).toHaveCount(0);
});

test('library cards offer the same confirmed actions and restore focus sensibly', async ({ page }) => {
  const sent = watchDestructive(page);
  await authenticate(page, 'library-actions@example.com');
  await uploadWithApi(page, 'First.pdf', pdfWithPages(1, 'First'));
  const second = await uploadWithApi(page, 'Second.pdf', pdfWithPages(1, 'Second'));
  await page.goto('/read/' + second);
  await expect(page.locator('#position')).toHaveText('1 / 1');
  await page.getByRole('button', { name: 'Thư viện', exact: true }).click();
  const first = card(page, 'First.pdf');
  const opened = card(page, 'Second.pdf');

  // Each card's menu is named after its document.
  await expect(menuToggle(first)).toHaveAccessibleName('Tùy chọn khác cho First.pdf');
  await menuToggle(opened).click();
  await opened.getByRole('button', { name: 'Xóa lịch sử đọc', exact: true }).click();
  await expect(dialog(page)).toContainText('Second.pdf');
  await dialog(page).getByRole('button', { name: 'Xóa lịch sử đọc' }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(opened.locator('time')).toHaveCount(0);
  await expect(menuToggle(opened)).toBeFocused();

  await menuToggle(first).click();
  await first.getByRole('button', { name: 'Xóa PDF', exact: true }).click();
  await expect(dialog(page)).toContainText('First.pdf');
  await dialog(page).getByRole('button', { name: 'Xóa PDF' }).click();
  await expect(first).toHaveCount(0);
  await expect(opened).toHaveCount(1);
  // The opener left with its card, so focus moves to the library heading.
  await expect(page.getByRole('heading', { name: 'Thư viện riêng' })).toBeFocused();
  expect(sent).toEqual(['clear-history', 'delete']);
});
