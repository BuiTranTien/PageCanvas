import { test, expect } from '@playwright/test';
import { authenticate, moveTo, open, pdfWithPages, post, summaries, unreadablePdf, uploadWithApi, waitForMetadata } from './pdf-fixtures.js';

async function signIn(tab, email) {
  await tab.goto('/');
  await tab.getByLabel('Email').fill(email);
  await tab.getByLabel('Mật khẩu').fill('password-for-tests');
  await tab.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await expect(tab.getByRole('heading', { name: 'Thư viện riêng' })).toBeVisible();
}

const continueReading = (tab) => tab.getByRole('region', { name: 'Tiếp tục đọc' });
const continueItem = (tab, name) => continueReading(tab).getByRole('listitem').filter({ hasText: name });

test('Continue reading lists opened documents with their position, independently of saving', async ({ page }) => {
  await authenticate(page, 'continue@example.com');
  const readerId = await uploadWithApi(page, 'Reader.pdf', pdfWithPages(4, 'Reader'));
  await uploadWithApi(page, 'Idle.pdf', pdfWithPages(3, 'Idle'));
  const unknownId = await uploadWithApi(page, 'Unknown.pdf', unreadablePdf());
  await waitForMetadata(page, 3);
  await page.reload();

  // Uploading alone never qualifies.
  await expect(continueReading(page).getByText('Chưa có PDF nào để đọc tiếp.')).toBeVisible();
  await expect(continueReading(page).getByRole('link')).toHaveCount(0);

  await open(page, readerId);
  await page.reload();
  await expect(continueItem(page, 'Reader.pdf')).toContainText('Trang 1/4 (25%)');
  await moveTo(page, readerId, 4);
  await page.reload();
  await expect(continueItem(page, 'Reader.pdf')).toContainText('Trang 4/4 (100%)');
  await moveTo(page, readerId, 2);
  await page.reload();
  await expect(continueItem(page, 'Reader.pdf')).toContainText('Trang 2/4 (50%)');
  await expect(continueReading(page).getByRole('listitem')).toHaveCount(1);

  // An unknown page count shows only the page, never a percentage.
  await open(page, unknownId);
  await page.reload();
  await expect(continueItem(page, 'Unknown.pdf')).toContainText('Trang 1');
  await expect(continueItem(page, 'Unknown.pdf')).not.toContainText('%');
  await expect(continueItem(page, 'Unknown.pdf')).not.toContainText('Trang 1/');
  // The document opened most recently comes first, regardless of where each reader stopped.
  await expect(continueReading(page).getByRole('listitem').getByRole('link')).toHaveText(['Unknown.pdf', 'Reader.pdf']);

  // Reading through the interface updates it when the reader returns, without a reload.
  await continueItem(page, 'Reader.pdf').getByRole('link', { name: 'Reader.pdf' }).click();
  await expect(page.locator('#position')).toHaveText('2 / 4');
  const synced = page.waitForResponse((response) => response.url().endsWith('/activity') && Number.isInteger(response.request().postDataJSON()?.page));
  await page.getByRole('button', { name: 'Trang sau' }).click();
  await synced;
  await page.getByRole('button', { name: 'Thư viện', exact: true }).click();
  await expect(continueItem(page, 'Reader.pdf')).toContainText('Trang 3/4 (75%)');

  // Clearing history removes membership but keeps the document.
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('#copies li').filter({ hasText: 'Reader.pdf' }).getByRole('button', { name: 'Xóa lịch sử đọc' }).click();
  await expect(continueItem(page, 'Reader.pdf')).toHaveCount(0);
  await expect(page.locator('#copies li').filter({ hasText: 'Reader.pdf' })).toHaveCount(1);
  await expect(continueItem(page, 'Unknown.pdf')).toHaveCount(1);

  // Activity from before the history was cleared cannot bring the document back.
  await open(page, readerId);
  await page.reload();
  await expect(page.locator('#copies li').filter({ hasText: 'Reader.pdf' })).toHaveCount(1);
  await expect(continueItem(page, 'Reader.pdf')).toHaveCount(0);
});

test('progress follows the newest position from either session, including backward moves', async ({ page, browser }) => {
  const email = 'progress@example.com';
  await authenticate(page, email);
  const id = await uploadWithApi(page, 'Shared.pdf', pdfWithPages(4, 'Shared'));
  await waitForMetadata(page, 1);
  await page.reload();
  await page.locator('#copies').getByRole('link', { name: 'Shared.pdf' }).click();
  await expect(page.locator('#position')).toHaveText('1 / 4');

  const device = await browser.newPage();
  try {
    await signIn(device, email);
    await moveTo(device, id, 3);
    await page.getByRole('button', { name: 'Thư viện', exact: true }).click();
    await expect(continueItem(page, 'Shared.pdf')).toContainText('Trang 3/4 (75%)');
    await continueItem(page, 'Shared.pdf').getByRole('link', { name: 'Shared.pdf' }).click();
    await expect(page.locator('#position')).toHaveText('3 / 4');

    await moveTo(device, id, 2);
    await page.getByRole('button', { name: 'Thư viện', exact: true }).click();
    await expect(continueItem(page, 'Shared.pdf')).toContainText('Trang 2/4 (50%)');
  } finally {
    await device.close();
  }
});

test('search, saved filter and sorting combine, and unopened documents follow opened ones', async ({ page }) => {
  await authenticate(page, 'search@example.com');
  const ids = {};
  for (const name of ['Alpha.pdf', 'Báo cáo.pdf', 'Beta.pdf', 'Delta report.pdf', 'Gamma.pdf']) {
    ids[name] = await uploadWithApi(page, name, pdfWithPages(2, name));
  }
  // Gamma is opened after Beta, so recency (Gamma first) disagrees with name order (Beta first).
  await open(page, ids['Beta.pdf']);
  const betaOpened = (await summaries(page)).find((copy) => copy.id === ids['Beta.pdf']).lastOpened;
  await expect.poll(() => Date.now() - betaOpened).toBeGreaterThan(1);
  await open(page, ids['Gamma.pdf']);
  await post(page, ids['Gamma.pdf'], 'save', 'true');
  await post(page, ids['Delta report.pdf'], 'save', 'true');
  const lastOpened = async () => (await summaries(page)).find((copy) => copy.id === ids['Beta.pdf']).lastOpened;
  const before = await lastOpened();
  await moveTo(page, ids['Beta.pdf'], 2);
  // Moving between pages never changes when the document was last opened.
  expect(await lastOpened()).toBe(before);
  await page.reload();

  const names = page.locator('#copies li').getByRole('link');
  const search = page.getByLabel('Tìm theo tên tệp');
  const sort = page.getByLabel('Sắp xếp');
  const savedOnly = page.getByRole('checkbox', { name: 'Chỉ hiện PDF đã lưu' });
  await expect(sort).toHaveValue('recent');
  await expect(names).toHaveText(['Gamma.pdf', 'Beta.pdf', 'Alpha.pdf', 'Báo cáo.pdf', 'Delta report.pdf']);

  await sort.selectOption('name');
  await expect(names).toHaveText(['Alpha.pdf', 'Báo cáo.pdf', 'Beta.pdf', 'Delta report.pdf', 'Gamma.pdf']);
  await sort.selectOption('recent');

  await search.fill('TA');
  await expect(names).toHaveText(['Beta.pdf', 'Delta report.pdf']);
  // Searching ignores case and Vietnamese diacritics.
  await search.fill('BAO cao');
  await expect(names).toHaveText(['Báo cáo.pdf']);
  await search.fill('TA');
  await savedOnly.check();
  await expect(names).toHaveText(['Delta report.pdf']);
  await search.fill('');
  await expect(names).toHaveText(['Gamma.pdf', 'Delta report.pdf']);

  await search.fill('zzz');
  await expect(page.getByText('Không có PDF nào khớp với bộ lọc hiện tại.')).toBeVisible();
  await expect(names).toHaveCount(0);
  await page.getByRole('button', { name: 'Xóa bộ lọc' }).click();
  await expect(search).toHaveValue('');
  await expect(savedOnly).not.toBeChecked();
  await expect(names).toHaveCount(5);
});
