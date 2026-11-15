import { test, expect } from '@playwright/test';
import { authenticate, open, pdfWithPages, summaries, uploadWithApi, waitForMetadata } from './pdf-fixtures.js';

const viewports = [
  { width: 320, gutter: 16, columns: 1 },
  { width: 390, gutter: 16, columns: 1 },
  { width: 899, gutter: 16 },
  { width: 900, gutter: 24 },
  { width: 1440, gutter: 24, wide: true },
];

// Contrast of every visible piece of text in the library against its nearest opaque background.
function lowContrast() {
  const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const rgba = (color) => {
    probe.clearRect(0, 0, 1, 1);
    probe.fillStyle = '#000';
    probe.fillStyle = color;
    probe.fillRect(0, 0, 1, 1);
    return [...probe.getImageData(0, 0, 1, 1).data];
  };
  const luminance = ([r, g, b]) => [r, g, b].map((value) => {
    const channel = value / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  }).reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
  const backgroundOf = (element) => {
    for (let node = element; node; node = node.parentElement) {
      const color = rgba(getComputedStyle(node).backgroundColor);
      if (color[3] === 255) return color;
    }
    return [255, 255, 255, 255];
  };
  const failures = [];
  const selector = ['h1', 'h2', 'p', 'a', 'label', 'button', 'time', 'span', 'select', 'input'].map((tag) => '#library ' + tag).join(', ');
  for (const element of document.querySelectorAll(selector)) {
    const hasText = element.matches('input, select') || [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent.trim());
    if (!element.offsetParent || element.disabled || !hasText) continue;
    const style = getComputedStyle(element);
    const fontSize = parseFloat(style.fontSize);
    const large = fontSize >= 24 || (fontSize >= 18.66 && Number(style.fontWeight) >= 700);
    const [light, dark] = [luminance(rgba(style.color)), luminance(backgroundOf(element))].sort((a, b) => b - a);
    const ratio = (light + 0.05) / (dark + 0.05);
    if (ratio < (large ? 3 : 4.5)) failures.push(`${element.tagName.toLowerCase()} "${element.textContent.trim().slice(0, 30)}" ${ratio.toFixed(2)}`);
  }
  return failures;
}

test('cards fit every width from 320 to 1440 px with accessible, tappable controls', async ({ page }) => {
  test.setTimeout(60_000);
  await authenticate(page, 'layout@example.com');
  const longName = 'Báo-cáo-' + 'rất-dài-không-có-dấu-cách-'.repeat(5) + 'cuối.pdf';
  const names = [longName, 'One.pdf', 'Two.pdf', 'Three.pdf', 'Four.pdf'];
  for (const name of names) await uploadWithApi(page, name, pdfWithPages(2, name.slice(0, 20)));
  await waitForMetadata(page, names.length);
  await open(page, (await summaries(page)).find((copy) => copy.name === longName).id);
  await page.reload();
  await expect(page.locator('#copies li')).toHaveCount(names.length);
  await expect(page.locator('#copies li img')).toHaveCount(names.length);
  await expect(page.locator('#continue-reading li')).toHaveCount(1);

  for (const { width, gutter, columns, wide } of viewports) {
    await page.setViewportSize({ width, height: 900 });
    const label = `${width}px`;
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, label + ' has no page-wide horizontal scrolling').toBeLessThanOrEqual(0);
    expect(await page.locator('main').evaluate((main) => getComputedStyle(main).paddingLeft), label + ' gutter').toBe(gutter + 'px');
    expect((await page.locator('main').boundingBox()).width, label + ' maximum width').toBeLessThanOrEqual(1280);

    const boxes = await page.locator('#copies li').evaluateAll((items) => items.map((item) => {
      const { left, width: itemWidth, right } = item.getBoundingClientRect();
      return { left, width: itemWidth, right, linkRight: item.querySelector('a').getBoundingClientRect().right };
    }));
    for (const box of boxes) {
      expect(box.width, label + ' card width').toBeGreaterThanOrEqual(239.5);
      expect(box.right, label + ' card inside viewport').toBeLessThanOrEqual(width);
      expect(box.linkRight, label + ' long names wrap inside their card').toBeLessThanOrEqual(box.right);
    }
    // The Continue reading entry wraps its long name too.
    expect(await page.locator('#continue-reading li').evaluate((item) => {
      const { right, left } = item.querySelector('a').getBoundingClientRect();
      return left >= 0 && right <= item.getBoundingClientRect().right + 0.5 && right <= innerWidth;
    }), label + ' Continue reading wraps long names').toBe(true);
    const columnCount = new Set(boxes.map((box) => Math.round(box.left))).size;
    if (columns) expect(columnCount, label + ' columns').toBe(columns);
    if (wide) expect(columnCount, label + ' columns').toBeGreaterThanOrEqual(3);

    // Touch targets are at least 44 x 44 CSS px.
    const small = await page.locator('#library').evaluate((library) => [...library.querySelectorAll('button, select, a, input[type=search], .filters label.check')]
      .filter((element) => element.offsetParent)
      .map((element) => [element, element.getBoundingClientRect()])
      .filter(([element, box]) => box.height < 43.5 || (element.matches('button, select') && box.width < 43.5))
      .map(([element, box]) => `${element.tagName.toLowerCase()} "${element.textContent.trim().slice(0, 20)}" ${Math.round(box.width)}x${Math.round(box.height)}`));
    expect(small, label + ' small targets').toEqual([]);
    expect(await page.evaluate(lowContrast), label + ' contrast').toEqual([]);
  }

  // Keyboard focus is clearly visible on the controls.
  await page.setViewportSize({ width: 390, height: 900 });
  await page.getByLabel('Tìm theo tên tệp').focus();
  const focused = [];
  for (let step = 0; step < 4; step++) {
    focused.push(await page.evaluate(() => {
      const { outlineStyle, outlineWidth } = getComputedStyle(document.activeElement);
      return { tag: document.activeElement.tagName, visible: outlineStyle !== 'none' && parseFloat(outlineWidth) >= 2 };
    }));
    await page.keyboard.press('Tab');
  }
  expect(focused.map((control) => control.tag)).toEqual(['INPUT', 'SELECT', 'INPUT', 'A']);
  expect(focused.every((control) => control.visible)).toBe(true);
});

test('the library explains loading, empty, error and recovery states', async ({ page }) => {
  await authenticate(page, 'states@example.com');
  await expect(page.getByText('Chưa có PDF trong thư viện. Hãy chọn tệp PDF ở phía trên để tải lên.')).toBeVisible();
  await expect(page.getByLabel('Tìm theo tên tệp')).toHaveCount(0);
  await uploadWithApi(page, 'State.pdf', pdfWithPages(1, 'State'));

  const release = Promise.withResolvers();
  await page.route('**/api/pdfs', async (route) => {
    await release.promise;
    await route.continue();
  }, { times: 1 });
  await page.reload();
  await expect(page.getByRole('status').filter({ hasText: 'Đang tải thư viện…' })).toBeVisible();
  release.resolve();
  await expect(page.locator('#copies li')).toHaveCount(1);

  await page.route('**/api/pdfs', (route) => route.abort(), { times: 1 });
  await page.reload();
  await expect(page.getByRole('alert')).toHaveText('Không thể kết nối. Vui lòng thử lại.');
  await page.getByRole('button', { name: 'Tải lại thư viện' }).click();
  await expect(page.locator('#copies li')).toHaveCount(1);
  await expect(page.getByRole('alert')).toHaveCount(0);
});
