import { test, expect } from '@playwright/test';
import { authenticate, japanesePdf, pdfWithPages, unreadablePdf, uploadWithApi } from './pdf-fixtures.js';

// Measures, inside the page, what a reader at this width would run into: page-wide horizontal
// overflow, interactive targets under 44×44 CSS px, and text below WCAG AA contrast.
function inspect() {
  // Any CSS colour, including Tailwind's oklch() values, resolved to sRGB by drawing it.
  const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const parse = (value) => {
    canvas.clearRect(0, 0, 1, 1);
    canvas.fillStyle = value;
    canvas.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
    return { r, g, b, a: a / 255 };
  };
  const luminance = ({ r, g, b }) => [r, g, b]
    .map((value) => value / 255)
    .map((value) => value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
    .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
  const contrast = (first, second) => {
    const [light, dark] = [luminance(first), luminance(second)].sort((a, b) => b - a);
    return (light + 0.05) / (dark + 0.05);
  };
  const white = { r: 255, g: 255, b: 255, a: 1 };
  const backdrop = (element) => {
    for (let node = element; node; node = node.parentElement) {
      const color = parse(getComputedStyle(node).backgroundColor);
      if (color && color.a > 0.5) return color;
      if (node.tagName === 'DIALOG') return white;
    }
    return white;
  };
  const shown = (element) => {
    const { width, height } = element.getBoundingClientRect();
    return width > 0 && height > 0 && !element.closest('[hidden], .sr-only')
      && getComputedStyle(element).visibility !== 'hidden';
  };
  const size = (element) => element.getBoundingClientRect();
  // A checkbox inside its label is activated by the whole label, and a visually hidden input is
  // operated through its label, so the label is the real target in both cases.
  const target = (element) => (element.type === 'checkbox' || element.matches('.sr-only')) && element.labels?.[0]
    ? element.labels[0] : element;

  const smallTargets = [...document.querySelectorAll('button, a[href], input, select, [role="tab"]')]
    .filter((element) => shown(target(element)))
    .filter((element) => size(target(element)).width < 44 || size(target(element)).height < 44)
    .map((element) => (element.textContent || element.getAttribute('aria-label') || element.type).trim());
  const lowContrast = [...document.querySelectorAll('body *')]
    .filter(shown)
    // The PDF text layer is transparent by design; disabled controls are exempt from contrast rules.
    .filter((element) => !element.closest('.textLayer, :disabled'))
    .filter((element) => [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim()))
    .filter((element) => {
      const style = getComputedStyle(element);
      const fontSize = parseFloat(style.fontSize);
      const large = fontSize >= 24 || (fontSize >= 18.66 && Number(style.fontWeight) >= 700);
      return contrast(parse(style.color), backdrop(element)) < (large ? 3 : 4.5);
    })
    .map((element) => element.textContent.trim());
  return {
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    smallTargets,
    lowContrast,
  };
}

async function expectComfortable(page, screen) {
  const report = await page.evaluate(inspect);
  expect(report.overflow, `${screen}: page-wide horizontal overflow`).toBeLessThanOrEqual(0);
  expect(report.smallTargets, `${screen}: targets under 44×44 px`).toEqual([]);
  expect(report.lowContrast, `${screen}: text under WCAG AA contrast`).toEqual([]);
  return report;
}

// An unbroken filename this long must wrap rather than widen cards, menus or dialogs.
const longName = 'Bao-cao-tong-hop-nam-hoc-2026-ban-chinh-thuc-khong-co-khoang-trang-nao-ca-de-kiem-tra-xuong-dong.pdf';

for (const width of [320, 390, 899, 900, 1440]) {
  test(`every screen stays readable and operable at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'PageCanvas' })).toBeFocused();
    await expectComfortable(page, 'welcome');
    expect((await page.locator('#auth').boundingBox()).width).toBeLessThanOrEqual(440);
    await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await expectComfortable(page, 'welcome with an error');

    // Upload through the interface so the upload result and its Read link are measured too.
    await authenticate(page, `viewport-${width}@example.com`);
    await page.getByLabel('Chọn PDF').setInputFiles({ name: longName, mimeType: 'application/pdf', buffer: pdfWithPages(3, 'Viewport') });
    await page.getByRole('button', { name: 'Tải lên' }).click();
    await expect(page.getByRole('status', { name: 'Kết quả tải lên' }).getByRole('link', { name: 'Đọc' })).toBeVisible();
    const card = page.locator('#copies li').filter({ hasText: 'Bao-cao' });
    await expect(card.getByRole('img', { name: /Ảnh xem trước trang đầu/ })).toBeVisible();
    await expectComfortable(page, 'library');
    expect((await page.locator('#library').boundingBox()).width).toBeLessThanOrEqual(1280);
    await card.getByRole('button', { name: /^Tùy chọn khác/ }).click();
    await expectComfortable(page, 'library menu');

    await card.getByRole('link', { name: longName }).click();
    await expect(page.getByText('Viewport page 1', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Trình đọc PDF' })).toBeFocused();
    const id = new URL(page.url()).pathname.split('/').at(-1);
    await expectComfortable(page, 'reader');
    await page.getByRole('textbox', { name: 'Đến trang' }).fill('0');
    await page.getByRole('button', { name: 'Đi', exact: true }).click();
    await expect(page.getByText('Nhập số nguyên từ 1 đến 3.')).toBeVisible();
    await expectComfortable(page, 'reader with a page-entry error');
    if (width < 900) {
      await page.getByRole('tab', { name: /^Minh họa/ }).click();
      await expectComfortable(page, 'illustration tab');
      await page.getByRole('tab', { name: 'PDF' }).click();
    }
    await page.getByRole('button', { name: /^Tùy chọn khác/ }).click();
    await expectComfortable(page, 'reader menu');
    await page.getByRole('button', { name: 'Xóa PDF', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(longName);
    await expectComfortable(page, 'confirmation dialog');
    const fits = await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth
      && element.getBoundingClientRect().right <= document.documentElement.clientWidth);
    expect(fits, 'the dialog fits its content and the viewport').toBe(true);
    await dialog.getByRole('button', { name: 'Hủy' }).click();
    expect(new URL(page.url()).pathname).toBe('/read/' + id);
  });
}

test('input errors are announced and associated with the fields they concern', async ({ page }) => {
  await page.goto('/');
  // Validation messages come from PageCanvas in Vietnamese, not from the browser's own language.
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  const invalid = 'Hãy nhập email hợp lệ và mật khẩu từ 8 đến 256 ký tự.';
  await expect(page.getByRole('alert')).toHaveText(invalid);
  await expect(page.getByLabel('Email')).toHaveAccessibleDescription(invalid);
  await page.getByLabel('Email').fill('nobody@example.com');
  await page.getByLabel('Mật khẩu').fill('wrong-password');
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  const problem = page.getByRole('alert');
  await expect(problem).toHaveText('Email hoặc mật khẩu không đúng.');
  for (const field of [page.getByLabel('Email'), page.getByLabel('Mật khẩu')]) {
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await expect(field).toHaveAccessibleDescription('Email hoặc mật khẩu không đúng.');
  }

  // A taken email concerns only the email field.
  await authenticate(page, 'field-errors@example.com');
  await page.getByRole('button', { name: 'Đăng xuất' }).click();
  await page.getByLabel('Email').fill('field-errors@example.com');
  await page.getByLabel('Mật khẩu').fill('password-for-tests');
  await page.getByRole('button', { name: 'Tạo tài khoản', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText('Email đã có tài khoản.');
  await expect(page.getByLabel('Email')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByLabel('Mật khẩu')).not.toHaveAttribute('aria-invalid', 'true');
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Thư viện riêng' })).toBeFocused();

  // The Vietnamese file picker keeps the real input in the tab order with a visible focus ring,
  // and its chosen-file state is part of the field's description.
  const file = page.getByLabel('Chọn PDF');
  const upload = page.locator('#upload');
  await page.getByRole('button', { name: 'Đăng xuất' }).focus();
  await page.keyboard.press('Tab');
  await expect(file).toBeFocused();
  const ring = await upload.locator('label').evaluate((label) => getComputedStyle(label).outlineStyle);
  expect(ring).toBe('solid');
  await expect(upload).toContainText('Chưa chọn tệp');
  await expect(upload).not.toContainText(/Choose|No file/i);
  await expect(file).toHaveAccessibleDescription('Chưa chọn tệp');
  await page.getByRole('button', { name: 'Tải lên' }).click();
  await expect(page.getByRole('alert')).toHaveText('Hãy chọn một tệp PDF.');
  await expect(file).toHaveAccessibleDescription(/Hãy chọn một tệp PDF\./);
  await file.setInputFiles({ name: 'Broken.pdf', mimeType: 'application/pdf', buffer: unreadablePdf() });
  await expect(upload).toContainText('Broken.pdf');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.getByRole('button', { name: 'Tải lên' }).click();
  const message = 'Không thể đọc tệp PDF. Hãy chọn tệp hợp lệ không có mật khẩu.';
  await expect(page.getByRole('alert')).toHaveText(message);
  await expect(file).toHaveAttribute('aria-invalid', 'true');
  await expect(file).toHaveAccessibleDescription(`Broken.pdf ${message}`);
  // Choosing another file clears the error from the field.
  await file.setInputFiles({ name: 'Fine.pdf', mimeType: 'application/pdf', buffer: pdfWithPages(1, 'Fine') });
  await page.getByRole('button', { name: 'Tải lên' }).click();
  await expect(page.getByRole('status', { name: 'Kết quả tải lên' })).toContainText('Đã tải PDF lên.');
  await expect(file).not.toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('the Node.js server serves the production build, direct routes and PDF.js assets', async ({ page }) => {
  // Direct loads of every route return the application shell; unknown API routes stay JSON.
  for (const route of ['/', '/library', '/read/00000000-0000-4000-8000-000000000000']) {
    const response = await page.request.get(route);
    expect(response.status(), route).toBe(200);
    expect(response.headers()['content-type'], route).toContain('text/html');
    expect(await response.text(), route).toContain('<div id="root">');
  }
  // Without a session, every API route answers 401 in JSON before routing.
  const api = await page.request.get('/api/does-not-exist');
  expect(api.status()).toBe(401);
  expect(api.headers()['content-type']).toContain('application/json');

  const assets = [];
  page.on('response', (response) => {
    const path = new URL(response.url()).pathname;
    if (/pdf\.worker|\/pdf-resources\//.test(path)) assets.push({ path, status: response.status(), type: response.headers()['content-type'] });
  });
  await authenticate(page, 'production@example.com');
  const unknown = await page.request.get('/api/does-not-exist');
  expect(unknown.status()).toBe(404);
  expect(unknown.headers()['content-type']).toContain('application/json');
  const id = await uploadWithApi(page, 'Japanese.pdf', japanesePdf());
  await page.goto('/read/' + id);
  // Text drawn with a bundled CMap reaches the selectable text layer.
  const text = page.locator('.textLayer').getByText('日本', { exact: true });
  await expect(text).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Trình đọc PDF' })).toBeFocused();
  await expect(text).toBeVisible();
  const worker = assets.find((asset) => asset.path.includes('pdf.worker'));
  expect(worker, 'the PDF.js worker loads').toMatchObject({ status: 200 });
  expect(worker.type).toMatch(/javascript/);
  expect(assets.some((asset) => asset.path.startsWith('/pdf-resources/cmaps/') && asset.status === 200),
    'bundled CMaps load').toBe(true);
  expect(assets.filter((asset) => asset.status >= 400)).toEqual([]);
});
