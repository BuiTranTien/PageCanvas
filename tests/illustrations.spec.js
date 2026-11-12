import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
let imageRequests = 0;
let fail = false;
let jpeg;
let complete;
let provider;

function fixture() {
  const pages = [
    '',
    '/Im1 Do',
    'BT /F1 24 Tf 20 200 Td (CHAPTER ONE) Tj ET',
    'BT /F1 12 Tf 20 200 Td (A child watches a fox in the forest.) Tj ET',
    '/Im1 Do BT /F1 12 Tf 20 200 Td (A boat floats across a moonlit lake.) Tj ET',
  ];
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R 6 0 R 7 0 R] /Count 5 >>',
    ...pages.map((_, i) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 8 0 R >> /XObject << /Im1 9 0 R >> >> /Contents ${10 + i} 0 R >>`),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length 7 >>\nstream\nff0000>\nendstream',
    ...pages.map((content) => `<< /Length ${content.length} >>\nstream\n${content}\nendstream`),
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const start = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(pdf);
}

test.beforeAll(async ({ browser }) => {
  const tab = await browser.newPage();
  jpeg = await tab.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    return canvas.toDataURL('image/jpeg').split(',')[1];
  });
  await tab.close();
  provider = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    response.setHeader('Content-Type', 'application/json');
    if (request.headers.authorization !== 'Bearer test-token') {
      response.writeHead(401);
      return response.end(JSON.stringify({ success: false, errors: [{ code: 10000 }] }));
    }
    if (request.url === '/accounts/test-account/ai/run/@cf/meta/llama-3.3-70b-instruct-fp8-fast') {
      const eligible = /fox|boat/.test(body.messages.find((message) => message.role === 'user').content);
      response.end(JSON.stringify({ success: true, result: {
        response: { eligible, prompt: eligible ? 'A forest scene' : '' },
      } }));
    } else if (request.url === '/accounts/test-account/ai/run/@cf/black-forest-labs/flux-1-schnell') {
      imageRequests++;
      await new Promise((resolve) => { complete = resolve; });
      response.end(JSON.stringify(fail ? { success: false } : { success: true, result: { image: imageRequests === 1 || imageRequests >= 5 ? jpeg : png } }));
    } else {
      response.writeHead(404);
      response.end(JSON.stringify({ success: false, errors: [{ code: 7000 }] }));
    }
  });
  await new Promise((resolve) => provider.listen(4191, '127.0.0.1', resolve));
});
test.afterAll(async () => {
  complete?.();
  provider.closeAllConnections();
  await new Promise((resolve) => provider.close(resolve));
});

test('eligible pages share a persistent illustration while skipped pages remain readable', async ({ page, context, browser }) => {
  test.setTimeout(90_000);
  await page.goto('/');
  await page.getByLabel('Email').fill('illustration@example.com');
  await page.getByLabel('Mật khẩu').fill('test-password');
  await page.getByRole('button', { name: 'Tạo tài khoản' }).click();
  await page.getByLabel('Chọn PDF').setInputFiles({ name: 'Scenes.pdf', mimeType: 'application/pdf', buffer: fixture() });
  await page.getByRole('button', { name: 'Tải lên' }).click();
  await page.getByRole('link', { name: 'Đọc', exact: true }).click();
  const panel = (tab) => tab.getByRole('region', { name: 'Minh họa' });
  for (let number = 1; number <= 3; number++) {
    await expect(page.locator('#position')).toHaveText(`${number} / 5`);
    await expect(panel(page)).toContainText('Trang này không có đủ văn bản để tạo minh họa');
    await expect(panel(page).getByRole('button', { name: 'Thử lại' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Trang sau' }).click();
  }
  await expect(panel(page)).toContainText('Đang tạo minh họa');
  await expect.poll(() => imageRequests).toBe(1);
  const second = await context.newPage();
  await second.goto(page.url());
  await expect(second.locator('#position')).toHaveText('4 / 5');
  await expect(panel(second)).toContainText('Đang tạo minh họa');
  expect(imageRequests).toBe(1);
  await page.getByRole('button', { name: 'Trang trước' }).click();
  complete();
  await expect(panel(second).getByRole('img')).toBeVisible();
  await page.getByRole('button', { name: 'Trang sau' }).click();
  await expect(panel(page).getByRole('img')).toBeVisible();
  await page.reload();
  await expect(panel(page).getByRole('img')).toBeVisible();
  expect(imageRequests).toBe(1);
  const jpegPath = await panel(page).getByRole('img').getAttribute('src');
  expect((await page.request.get(jpegPath)).headers()['content-type']).toBe('image/jpeg');
  await expect(panel(page).getByRole('img')).toHaveJSProperty('naturalWidth', 1);
  await page.getByRole('button', { name: 'Trang sau' }).click();
  await expect(panel(page)).toContainText('Đang tạo minh họa');
  await expect.poll(() => imageRequests).toBe(2);
  fail = true;
  complete();
  await expect(panel(page).getByRole('button', { name: 'Thử lại', exact: true })).toBeVisible();
  await page.reload();
  await expect(panel(page).getByRole('button', { name: 'Thử lại', exact: true })).toBeVisible();
  expect(imageRequests).toBe(2);
  await panel(page).getByRole('button', { name: 'Thử lại', exact: true }).click();
  await expect(panel(page)).toContainText('Đang tạo minh họa');
  fail = false;
  complete();
  await expect(panel(page).getByRole('img')).toBeVisible();
  await expect(panel(page).getByRole('img')).toHaveJSProperty('naturalWidth', 1);
  await panel(page).getByRole('button', { name: 'Tạo lại' }).click();
  await expect(panel(page)).toContainText('Đang tạo minh họa');
  await expect(panel(page).getByRole('img')).toBeVisible();
  fail = true;
  complete();
  await expect(panel(page).getByRole('button', { name: 'Thử lại', exact: true })).toBeVisible();
  await page.reload();
  await expect(panel(page).getByRole('img')).toBeVisible();
  await expect(panel(page).getByRole('button', { name: 'Thử lại', exact: true })).toBeVisible();
  expect(imageRequests).toBe(4);
  await panel(page).getByRole('button', { name: 'Thử lại', exact: true }).click();
  await expect(panel(page)).toContainText('Đang tạo minh họa');
  fail = false;
  complete();
  await expect(panel(page).getByRole('button', { name: 'Tạo lại' })).toBeVisible();
  expect((await page.request.get(await panel(page).getByRole('img').getAttribute('src'))).headers()['content-type']).toBe('image/jpeg');
  const originalUrl = page.url();
  const imagePath = await panel(page).getByRole('img').getAttribute('src');
  await page.getByRole('button', { name: 'Thư viện', exact: true }).click();
  await page.getByLabel('Chọn PDF').setInputFiles({ name: 'Same.pdf', mimeType: 'application/pdf', buffer: fixture() });
  await page.getByRole('button', { name: 'Tải lên' }).click();
  await page.getByRole('link', { name: 'Đọc', exact: true }).click();
  await expect(page).toHaveURL(originalUrl);
  await expect(panel(page).getByRole('img')).toBeVisible();
  expect(imageRequests).toBe(5);

  const savedImage = await (await page.request.get(imagePath)).body();
  await page.getByRole('button', { name: 'Thư viện', exact: true }).click();
  await page.locator('#copies').getByRole('button', { name: 'Lưu PDF', exact: true }).click();
  await page.locator('#copies').getByRole('button', { name: 'Bỏ lưu PDF', exact: true }).click();
  await expect(page.locator('#saved-copies li')).toHaveCount(0);
  await expect(page.locator('#copies time')).toBeVisible();
  expect(await (await page.request.get(imagePath)).body()).toEqual(savedImage);
  await page.goto(originalUrl);
  await expect(panel(page).getByRole('img')).toHaveJSProperty('naturalWidth', 1);
  await page.getByRole('button', { name: 'Thư viện', exact: true }).click();
  await page.locator('#copies').getByRole('button', { name: 'Lưu PDF', exact: true }).click();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Xóa lịch sử đọc' }).click();
  await expect(page.locator('#copies time')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'PDF đã lưu' }).getByRole('link')).toBeVisible();
  await page.locator('#copies').getByRole('link').click();
  await expect(page.locator('#position')).toHaveText('1 / 5');
  for (let number = 1; number < 5; number++) {
    await page.getByRole('button', { name: 'Trang sau' }).click();
    await expect(page.locator('#position')).toHaveText(`${number + 1} / 5`);
  }
  await expect(panel(page).getByRole('img')).toHaveJSProperty('naturalWidth', 1);
  expect(await (await page.request.get(await panel(page).getByRole('img').getAttribute('src'))).body()).toEqual(savedImage);
  expect(imageRequests).toBe(5);

  const stranger = await browser.newPage();
  try {
    await stranger.goto('/');
    await stranger.getByLabel('Email').fill('stranger@example.com');
    await stranger.getByLabel('Mật khẩu').fill('test-password');
    await stranger.getByRole('button', { name: 'Tạo tài khoản' }).click();
    await expect(stranger.getByRole('heading', { name: 'Thư viện riêng' })).toBeVisible();
    expect((await stranger.request.get(imagePath)).status()).toBe(404);
    expect((await stranger.request.post(imagePath.replace('/image', ''), {
      headers: { 'X-PageCanvas': '1' },
    })).status()).toBe(404);
  } finally {
    await stranger.close();
    await second.close();
  }
});

test('deletion removes illustrations and late generation cannot attach to a reupload', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Email').fill('delete-images@example.com');
  await page.getByLabel('Mật khẩu').fill('test-password');
  await page.getByRole('button', { name: 'Tạo tài khoản' }).click();
  const startingRequests = imageRequests;
  fail = false;
  const file = { name: 'Delete-scenes.pdf', mimeType: 'application/pdf', buffer: fixture() };
  const upload = async () => {
    await page.getByLabel('Chọn PDF').setInputFiles(file);
    await page.getByRole('button', { name: 'Tải lên' }).click();
    await page.getByRole('link', { name: 'Đọc', exact: true }).click();
    await expect(page.locator('#position')).toHaveText('1 / 5');
  };
  const moveToFour = async () => {
    for (let number = 1; number < 4; number++) {
      await page.getByRole('button', { name: 'Trang sau' }).click();
      await expect(page.locator('#position')).toHaveText(`${number + 1} / 5`);
    }
  };
  await upload();
  await moveToFour();
  await expect.poll(() => imageRequests).toBe(startingRequests + 1);
  const oldJob = complete;
  const oldUrl = page.url();
  const oldId = new URL(oldUrl).pathname.split('/').at(-1);
  await page.getByRole('button', { name: 'Thư viện', exact: true }).click();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Xóa PDF', exact: true }).click();
  await expect(page.locator('#copies li')).toHaveCount(0);
  await upload();
  await expect(page).not.toHaveURL(oldUrl);
  await moveToFour();
  await expect.poll(() => imageRequests).toBe(startingRequests + 2);
  const freshJob = complete;
  oldJob();
  await expect(page.locator('#illustration')).toContainText('Đang tạo minh họa');
  expect((await page.request.get(`/api/pdfs/${oldId}/pages/4/illustration/image`)).status()).toBe(404);
  freshJob();
  await expect(page.locator('#illustration img')).toHaveJSProperty('naturalWidth', 1);
  const imagePath = await page.locator('#illustration img').getAttribute('src');
  await page.getByRole('button', { name: 'Thư viện', exact: true }).click();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Xóa PDF', exact: true }).click();
  await expect(page.locator('#copies li')).toHaveCount(0);
  expect((await page.request.get(imagePath)).status()).toBe(404);
});
