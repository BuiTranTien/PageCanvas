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

test('a reader can reopen and navigate a private PDF', async ({ page, browser }) => {
  async function authenticate(tab, email, action) {
    await tab.goto('/');
    await tab.getByLabel('Email').fill(email);
    await tab.getByLabel('Mật khẩu').fill('password-for-tests');
    await tab.getByRole('button', { name: action, exact: true }).click();
    await expect(tab.getByRole('heading', { name: 'Thư viện riêng' })).toBeVisible();
  }

  await authenticate(page, 'owner@example.com', 'Tạo tài khoản');
  const file = { name: 'Private.pdf', mimeType: 'application/pdf', buffer: twoPagePdf() };
  await page.getByLabel('Chọn PDF').setInputFiles(file);
  await page.getByRole('button', { name: 'Tải lên' }).click();
  await expect(page.getByText('First page', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Trang sau' }).click();
  await expect(page.getByText('日本', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Trang trước' }).click();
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
  } finally {
    await other.close();
  }
});
