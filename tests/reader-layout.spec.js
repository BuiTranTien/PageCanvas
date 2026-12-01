import { test, expect } from '@playwright/test';
import { authenticate, pdfWithBrokenSecondPage, pdfWithPages, uploadWithApi } from './pdf-fixtures.js';

// Records page movements and illustration generation requests sent by the reader.
function watchTraffic(page) {
  const traffic = { generation: 0, opened: 0, moves: [] };
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/illustration$/.test(request.url())) traffic.generation += 1;
    if (request.url().endsWith('/activity')) {
      const body = request.postDataJSON();
      if (body.opened) traffic.opened += 1;
      else traffic.moves.push(body.page);
    }
  });
  return traffic;
}

// The rendered page's width compared with the PDF region that contains it.
const geometry = (page) => page.evaluate(() => {
  const paper = document.querySelector('#paper');
  const sheet = paper.querySelector('.pdf-page');
  return {
    width: sheet.getBoundingClientRect().width,
    inner: paper.clientWidth,
    overflow: paper.scrollWidth - paper.clientWidth,
  };
});
const zoomLevel = (page) => page.locator('#zoom-level');
const zoomIn = (page) => page.getByRole('button', { name: 'Phóng to' });
const zoomOut = (page) => page.getByRole('button', { name: 'Thu nhỏ' });
const fitButton = (page) => page.getByRole('button', { name: 'Vừa chiều rộng' });
const percent = async (page) => Number((await zoomLevel(page).textContent()).replace('%', ''));

// Zooms in from the current level until the requested manual percentage is shown.
async function zoomTo(page, level) {
  const reached = async () => (await zoomLevel(page).textContent()) === level + '%'
    && (await fitButton(page).getAttribute('aria-pressed')) === 'false';
  for (let step = 0; step < 12 && !(await reached()); step++) await zoomIn(page).click();
  expect(await reached()).toBe(true);
}

// One PDF point is 96/72 CSS px at 100%; the fixture pages are 300 points wide.
const widthAt = (level) => 300 * (96 / 72) * (level / 100);

// Opens a fresh private PDF in the reader and waits for its first page.
async function openReader(page, email, pages = 5) {
  await authenticate(page, email);
  const id = await uploadWithApi(page, 'Layout.pdf', pdfWithPages(pages, 'Layout'));
  await page.goto('/read/' + id);
  await expect(page.locator('#position')).toHaveText(`1 / ${pages}`);
  await expect(page.getByText('Layout page 1', { exact: true })).toBeVisible();
  return id;
}

const savedPage = async (page, id) => {
  const response = await page.request.get('/api/pdfs/' + id);
  return Number(response.headers()['x-reading-page']);
};

const pdfPane = (page) => page.locator('#paper');
// A side region in the wide layout, the Illustration tab's panel in the narrow one.
const panel = (page) => page.getByRole('region', { name: 'Minh họa' })
  .or(page.getByRole('tabpanel', { name: 'Minh họa' }));
const noPageScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const entry = (page) => page.getByRole('textbox', { name: 'Đến trang' });
const go = (page) => page.getByRole('button', { name: 'Đi', exact: true });

test('page entry commits only on Enter or Go and explains invalid values', async ({ page }) => {
  const id = await openReader(page, 'entry@example.com');
  const problem = page.locator('#page-entry-error');

  // Typing alone does not navigate.
  await entry(page).fill('3');
  await expect(page.locator('#position')).toHaveText('1 / 5');
  await entry(page).press('Enter');
  await expect(page.locator('#position')).toHaveText('3 / 5');
  await expect(page.getByText('Layout page 3', { exact: true })).toBeVisible();
  await expect(problem).toHaveCount(0);

  for (const bad of ['', 'abc', '2.5', '0', '6', '-1', '1e1', '99999999999999999999']) {
    await entry(page).fill(bad);
    await go(page).click();
    await expect(page.locator('#position'), `"${bad}" keeps the page`).toHaveText('3 / 5');
    await expect(problem).toHaveText('Nhập số nguyên từ 1 đến 5.');
    await expect(entry(page)).toHaveAttribute('aria-invalid', 'true');
    await expect(entry(page)).toHaveAccessibleDescription('Nhập số nguyên từ 1 đến 5.');
  }

  await entry(page).fill('5');
  await go(page).click();
  await expect(page.locator('#position')).toHaveText('5 / 5');
  await expect(problem).toHaveCount(0);
  await expect(entry(page)).not.toHaveAttribute('aria-invalid', 'true');

  // Boundaries disable the neighbouring controls.
  await expect(page.getByRole('button', { name: 'Trang sau' })).toBeDisabled();
  await entry(page).fill('1');
  await entry(page).press('Enter');
  await expect(page.locator('#position')).toHaveText('1 / 5');
  await expect(page.getByRole('button', { name: 'Trang trước' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Trang sau' })).toBeEnabled();

  // An invalid message disappears when the page changes another way.
  await entry(page).fill('x');
  await entry(page).press('Enter');
  await expect(problem).toBeVisible();
  await page.getByRole('button', { name: 'Trang sau' }).click();
  await expect(page.locator('#position')).toHaveText('2 / 5');
  await expect(problem).toHaveCount(0);
  await expect(entry(page)).toHaveValue('2');
  await expect.poll(() => savedPage(page, id)).toBe(2);
});

test('narrow screens use PDF and Illustration tabs with page controls in both', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openReader(page, 'tabs@example.com');
  const tabs = page.getByRole('tablist');
  const pdfTab = tabs.getByRole('tab', { name: 'PDF' });
  const illustrationTab = tabs.getByRole('tab', { name: 'Minh họa' });
  await expect(pdfTab).toHaveAttribute('aria-selected', 'true');
  await expect(pdfPane(page)).toBeVisible();
  await expect(panel(page)).toBeHidden();
  await expect(page.getByRole('button', { name: /minh họa$/ })).toHaveCount(0);
  // The hidden tab carries a small text status for the current page's illustration.
  await expect(illustrationTab).toHaveAccessibleName(/^Minh họa · \S/);

  await illustrationTab.click();
  await expect(illustrationTab).toHaveAttribute('aria-selected', 'true');
  await expect(illustrationTab).toHaveAccessibleName('Minh họa');
  await expect(panel(page)).toBeVisible();
  await expect(pdfPane(page)).toBeHidden();
  // Changing pages in the Illustration tab keeps that tab selected.
  await expect(entry(page)).toBeVisible();
  await page.getByRole('button', { name: 'Trang sau' }).click();
  await expect(page.locator('#position')).toHaveText('2 / 5');
  await expect(illustrationTab).toHaveAttribute('aria-selected', 'true');
  await entry(page).fill('4');
  await go(page).click();
  await expect(page.locator('#position')).toHaveText('4 / 5');
  await expect(panel(page)).toBeVisible();

  // Tabs follow the arrow, Home and End keys, with roving focus.
  await illustrationTab.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(pdfTab).toBeFocused();
  await expect(pdfTab).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowLeft');
  await expect(illustrationTab).toBeFocused();
  await page.keyboard.press('Home');
  await expect(pdfTab).toBeFocused();
  await page.keyboard.press('End');
  await expect(illustrationTab).toBeFocused();
  await expect(illustrationTab).toHaveAttribute('aria-selected', 'true');
  await expect(pdfTab).toHaveAttribute('tabindex', '-1');
  expect(await noPageScroll(page)).toBeLessThanOrEqual(0);
});

test('wide screens show a 320 px panel capped at 35% and remember the collapse choice', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const id = await openReader(page, 'panel@example.com');
  await expect(page.getByRole('tablist')).toHaveCount(0);
  await expect(panel(page)).toBeVisible();
  await expect(pdfPane(page)).toBeVisible();
  const widths = () => page.evaluate(() => ({
    panel: document.querySelector('#illustration').getBoundingClientRect().width,
    area: document.querySelector('.reading-layout').getBoundingClientRect().width,
    pdf: document.querySelector('#paper').getBoundingClientRect().width,
  }));
  const open = await widths();
  expect(open.panel).toBeCloseTo(320, 0);

  await page.getByRole('button', { name: 'Ẩn minh họa' }).click();
  await expect(panel(page)).toBeHidden();
  const collapsed = await widths();
  expect(collapsed.pdf).toBeGreaterThan(open.pdf + 300);
  await expect(page.locator('#position')).toHaveText('1 / 5');
  await expect(page.getByRole('button', { name: 'Hiện minh họa' })).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('button', { name: 'Hiện minh họa' })).toHaveAccessibleName(/^Hiện minh họa · \S/);
  await expect(page.getByRole('button', { name: 'Ẩn minh họa' })).toHaveCount(0);

  // The choice is remembered for later visits and other documents.
  await page.reload();
  await expect(page.getByText('Layout page 1', { exact: true })).toBeVisible();
  await expect(panel(page)).toBeHidden();
  const other = await uploadWithApi(page, 'Second.pdf', pdfWithPages(2, 'Second'));
  await page.goto('/read/' + other);
  await expect(page.locator('#position')).toHaveText('1 / 2');
  await expect(panel(page)).toBeHidden();
  await page.getByRole('button', { name: 'Hiện minh họa' }).click();
  await expect(panel(page)).toBeVisible();
  await page.goto('/read/' + id);
  await expect(panel(page)).toBeVisible();

  // Exactly 900 px is wide; the panel never exceeds 35% of the reading area.
  await page.setViewportSize({ width: 900, height: 900 });
  await expect(page.getByRole('tablist')).toHaveCount(0);
  const edge = await widths();
  expect(edge.panel).toBeLessThanOrEqual(edge.area * 0.35 + 0.5);
  expect(edge.panel).toBeLessThan(320);
  expect(await noPageScroll(page)).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 899, height: 900 });
  await expect(page.getByRole('tablist')).toBeVisible();
  expect(await noPageScroll(page)).toBeLessThanOrEqual(0);
});

test('live resize keeps the page and illustration job while tab and panel choices follow the rules', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const traffic = watchTraffic(page);
  const id = await openReader(page, 'resize@example.com');

  await entry(page).fill('3');
  await entry(page).press('Enter');
  await expect(page.locator('#position')).toHaveText('3 / 5');
  await expect(panel(page)).toBeVisible();
  await expect.poll(() => traffic.moves).toEqual([3]);
  await expect.poll(() => traffic.generation).toBe(2);
  // A manual zoom level survives every layout change below.
  await zoomOut(page).click();
  await expect(fitButton(page)).toHaveAttribute('aria-pressed', 'false');
  const level = await zoomLevel(page).textContent();

  await page.getByRole('button', { name: 'Ẩn minh họa' }).click();
  await page.setViewportSize({ width: 600, height: 900 });
  await expect(page.getByRole('tab', { name: 'PDF' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: 'Minh họa' }).click();
  await expect(panel(page)).toBeVisible();
  await page.setViewportSize({ width: 1000, height: 900 });
  // Returning to the wide layout restores the remembered (collapsed) panel preference.
  await expect(panel(page)).toBeHidden();
  await expect(pdfPane(page)).toBeVisible();
  await page.getByRole('button', { name: 'Hiện minh họa' }).click();
  await page.setViewportSize({ width: 500, height: 900 });
  // Entering narrow selects PDF even though Illustration was last used.
  await expect(page.getByRole('tab', { name: 'PDF' })).toHaveAttribute('aria-selected', 'true');
  await expect(panel(page)).toBeHidden();
  await expect(page.locator('#position')).toHaveText('3 / 5');
  await expect(page.getByText('Layout page 3', { exact: true })).toBeAttached();
  await expect(zoomLevel(page)).toHaveText(level);
  await expect(fitButton(page)).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(async () => Math.round((await geometry(page)).width)).toBe(widthAt(Number(level.replace('%', ''))));

  // Presentation changes neither recorded page movement nor restarted generation: the next
  // real page move is the only traffic after page 3.
  await page.getByRole('button', { name: 'Trang sau' }).click();
  await expect.poll(() => traffic.moves).toEqual([3, 4]);
  await expect.poll(() => traffic.generation).toBe(3);
  expect(traffic.opened).toBe(1);
  expect(new URL(page.url()).pathname).toBe('/read/' + id);
});

test('fit-to-width is the default and manual zoom moves in 25-point steps from 50% to 300%', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const traffic = watchTraffic(page);
  await openReader(page, 'zoom@example.com');
  await expect.poll(() => traffic.generation).toBe(1);
  await expect.poll(() => traffic.opened).toBe(1);

  await expect(fitButton(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(zoomLevel(page)).toHaveText(/^\d+%$/);
  const fitted = await geometry(page);
  expect(fitted.inner - fitted.width).toBeGreaterThanOrEqual(0);
  expect(fitted.inner - fitted.width).toBeLessThan(4);
  expect(fitted.overflow).toBeLessThanOrEqual(0);

  // Fit-to-width recalculates when the panel releases or takes back space.
  await page.getByRole('button', { name: 'Ẩn minh họa' }).click();
  await expect.poll(async () => (await geometry(page)).width).toBeGreaterThan(fitted.width + 300);
  const wider = await geometry(page);
  expect(wider.inner - wider.width).toBeLessThan(4);
  await page.getByRole('button', { name: 'Hiện minh họa' }).click();
  await expect.poll(async () => Math.round((await geometry(page)).width)).toBe(Math.round(fitted.width));

  // Leaving fit-to-width picks the nearest 25-point step below the fitted size, then moves by 25.
  await zoomOut(page).click();
  let level = await percent(page);
  expect(level % 25).toBe(0);
  expect(widthAt(level)).toBeLessThan(fitted.width);
  while (level > 50) {
    await zoomOut(page).click();
    level -= 25;
    await expect(zoomLevel(page)).toHaveText(level + '%');
  }
  await expect(zoomOut(page)).toBeDisabled();
  await expect.poll(async () => Math.round((await geometry(page)).width)).toBe(widthAt(50));
  await zoomIn(page).click();
  await expect(zoomLevel(page)).toHaveText('75%');
  await expect.poll(async () => Math.round((await geometry(page)).width)).toBe(widthAt(75));
  await zoomTo(page, 300);
  await expect(zoomIn(page)).toBeDisabled();
  await expect.poll(async () => Math.round((await geometry(page)).width)).toBe(widthAt(300));
  // Manual zoom scrolls horizontally inside the PDF region only; the text layer stays in place.
  expect((await geometry(page)).overflow).toBeGreaterThan(0);
  expect(await noPageScroll(page)).toBeLessThanOrEqual(0);
  await expect(page.getByText('Layout page 1', { exact: true })).toBeAttached();

  // Zoom survives a page change in this session.
  await page.getByRole('button', { name: 'Trang sau' }).click();
  await expect(page.locator('#position')).toHaveText('2 / 5');
  await expect(zoomLevel(page)).toHaveText('300%');
  await expect.poll(async () => Math.round((await geometry(page)).width)).toBe(widthAt(300));
  await fitButton(page).click();
  await expect(fitButton(page)).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => Math.round((await geometry(page)).width)).toBe(Math.round(fitted.width));

  // Zoom and panel changes recorded only the page movement and generation for the new page.
  await expect.poll(() => traffic.moves).toEqual([2]);
  await expect.poll(() => traffic.generation).toBe(2);
  expect(traffic.opened).toBe(1);

  // Reopening the document resets the zoom.
  await zoomOut(page).click();
  await expect(fitButton(page)).toHaveAttribute('aria-pressed', 'false');
  await page.reload();
  await expect(page.locator('#position')).toHaveText('2 / 5');
  await expect(fitButton(page)).toHaveAttribute('aria-pressed', 'true');
});

test('a 320 px reader keeps zoomed content scrolling inside the PDF region with 44 px targets', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await openReader(page, 'narrow@example.com');
  expect(await noPageScroll(page)).toBeLessThanOrEqual(0);
  expect((await geometry(page)).overflow).toBeLessThanOrEqual(0);

  await zoomTo(page, 300);
  await expect.poll(async () => (await geometry(page)).overflow).toBeGreaterThan(0);
  expect(await noPageScroll(page)).toBeLessThanOrEqual(0);

  const small = await page.locator('#reader').locator('button:visible, input:visible').evaluateAll((controls) =>
    controls.map((control) => {
      const { width, height } = control.getBoundingClientRect();
      return { name: control.textContent || control.id, width, height };
    }).filter(({ width, height }) => width < 44 || height < 44));
  expect(small).toEqual([]);
});

test('switching tabs keeps the PDF scroll position and a new page starts at the top', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openReader(page, 'scroll@example.com');
  await zoomTo(page, 200);
  await expect.poll(async () => Math.round((await geometry(page)).width)).toBe(widthAt(200));
  const scroll = () => pdfPane(page).evaluate((paper) => ({ top: paper.scrollTop, left: paper.scrollLeft }));
  await pdfPane(page).evaluate((paper) => paper.scrollTo(150, 300));
  await expect.poll(scroll).toEqual({ top: 300, left: 150 });

  await page.getByRole('tab', { name: 'Minh họa' }).click();
  await expect(pdfPane(page)).toBeHidden();
  await page.getByRole('tab', { name: 'PDF' }).click();
  await expect.poll(scroll).toEqual({ top: 300, left: 150 });

  await page.getByRole('button', { name: 'Trang sau' }).click();
  await expect(page.getByText('Layout page 2', { exact: true })).toBeAttached();
  await expect.poll(scroll).toEqual({ top: 0, left: 0 });

  // A page chosen while the Illustration tab is open also starts at the top.
  await pdfPane(page).evaluate((paper) => paper.scrollTo(100, 250));
  await expect.poll(scroll).toEqual({ top: 250, left: 100 });
  await page.getByRole('tab', { name: 'Minh họa' }).click();
  await page.getByRole('button', { name: 'Trang sau' }).click();
  await expect(page.locator('#position')).toHaveText('3 / 5');
  await page.getByRole('tab', { name: 'PDF' }).click();
  await expect(page.getByText('Layout page 3', { exact: true })).toBeAttached();
  await expect.poll(scroll).toEqual({ top: 0, left: 0 });
  await expect(zoomLevel(page)).toHaveText('200%');
});

test('a page that fails to render keeps the reader with Retry and Library and records no position', async ({ page }) => {
  const traffic = watchTraffic(page);
  await authenticate(page, 'broken@example.com');
  const id = await uploadWithApi(page, 'Broken.pdf', pdfWithBrokenSecondPage());
  await page.goto('/read/' + id);
  await expect(page.getByText('Broken first page', { exact: true })).toBeVisible();
  await expect.poll(() => traffic.opened).toBe(1);

  await page.getByRole('button', { name: 'Trang sau' }).click();
  await expect(page.getByRole('alert')).toHaveText('Không thể hiển thị trang PDF.');
  await expect(page.locator('#position')).toHaveText('1 / 2');
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByRole('alert')).toHaveText('Không thể hiển thị trang PDF.');
  await expect(page.getByRole('button', { name: 'Thử lại' })).toBeVisible();
  expect(traffic.moves).toEqual([]);
  expect(traffic.generation).toBe(1);
  expect(await savedPage(page, id)).not.toBe(2);

  await page.getByRole('button', { name: 'Thư viện', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Thư viện riêng' })).toBeVisible();
  expect(traffic.moves).toEqual([]);
});

test('a failed PDF download keeps the reader with Retry and records no visit until it renders', async ({ page }) => {
  const traffic = watchTraffic(page);
  await authenticate(page, 'download@example.com');
  const id = await uploadWithApi(page, 'Download.pdf', pdfWithPages(2, 'Download'));
  await page.route('**/api/pdfs/' + id, (route) => route.fulfill({
    status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Máy chủ tạm thời không khả dụng.' }),
  }));
  await page.goto('/read/' + id);
  await expect(page.getByRole('alert')).toHaveText('Máy chủ tạm thời không khả dụng.');
  await expect(page.getByRole('button', { name: 'Thư viện', exact: true })).toBeVisible();
  expect(traffic.opened).toBe(0);

  await page.unroute('**/api/pdfs/' + id);
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByText('Download page 1', { exact: true })).toBeVisible();
  await expect.poll(() => traffic.opened).toBe(1);
});
