import { expect } from '@playwright/test';

export function pdfWithPages(count, label) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${Array.from({ length: count }, (_, i) => `${3 + i} 0 R`).join(' ')}] /Count ${count} >>`,
    ...Array.from({ length: count }, (_, i) =>
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << /Font << /F1 ${3 + count} 0 R >> >> /Contents ${4 + count + i} 0 R >>`),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...Array.from({ length: count }, (_, i) => {
      const content = `BT /F1 24 Tf 40 300 Td (${label} page ${i + 1}) Tj ET\n`;
      return `<< /Length ${content.length} >>\nstream\n${content}endstream`;
    }),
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

// Passes the server's cheap upload check but cannot be parsed, so extraction records a failure.
export const unreadablePdf = () => Buffer.from('%PDF-1.4\nthis is not a PDF document\n');

export async function authenticate(tab, email) {
  await tab.goto('/');
  await tab.getByLabel('Email').fill(email);
  await tab.getByLabel('Mật khẩu').fill('password-for-tests');
  await tab.getByRole('button', { name: 'Tạo tài khoản', exact: true }).click();
  await expect(tab.getByRole('heading', { name: 'Thư viện riêng' })).toBeVisible();
}

export async function uploadWithApi(tab, name, buffer) {
  const response = await tab.request.post('/api/pdfs?name=' + encodeURIComponent(name), {
    headers: { 'X-PageCanvas': '1' }, data: buffer,
  });
  expect(response.ok()).toBe(true);
  return (await response.json()).id;
}

export const summaries = async (tab) => (await tab.request.get('/api/pdfs')).json();
export const card = (tab, name) => tab.locator('#copies li').filter({ hasText: name });

// Extraction reads the page count, then fails to render the page: a partial result without a thumbnail.
export function pagesOnlyPdf() {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', 'null'];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 4\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
  pdf += `trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

export const longWait = { timeout: 20_000 };
