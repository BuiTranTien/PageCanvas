import { expect } from '@playwright/test';

// Serialises numbered objects into a PDF with a cross-reference table.
function assemble(objects) {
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
  return assemble(objects);
}

// One page of Japanese text in a CID font, which PDF.js can only render with its bundled CMaps.
export function japanesePdf() {
  const content = 'BT /F1 24 Tf 40 300 Td <65E5672C> Tj ET\n';
  return assemble([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << /Font << /F1 4 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Font /Subtype /Type0 /BaseFont /HeiseiMin-W3 /Encoding /UniJIS-UCS2-H /DescendantFonts [5 0 R] >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HeiseiMin-W3 /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}endstream`,
  ]);
}

// Page 1 renders; page 2 is a null object, so opening it fails while the page count stays readable.
export function pdfWithBrokenSecondPage() {
  const content = 'BT /F1 24 Tf 40 300 Td (Broken first page) Tj ET\n';
  return assemble([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>',
    'null',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${content.length} >>\nstream\n${content}endstream`,
  ]);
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

// Chooses a destructive action from a copy's secondary menu (in a library card or the reader) and
// confirms it in the dialog.
export async function confirmDocumentAction(scope, action) {
  const page = 'page' in scope && typeof scope.page === 'function' ? scope.page() : scope;
  await scope.getByRole('button', { name: /^Tùy chọn khác/ }).click();
  await scope.getByRole('button', { name: action, exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: action, exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}
export const card = (tab, name) => tab.locator('#copies li').filter({ hasText: name });

// Extraction reads the page count, then fails to render the page: a partial result without a thumbnail.
export function pagesOnlyPdf() {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', 'null'];
  return assemble(objects);
}

export const longWait = { timeout: 20_000 };

export const post = (tab, id, operation, data) => tab.request.post(`/api/pdfs/${id}/${operation}`, { headers: { 'X-PageCanvas': '1' }, data });
const activity = (tab, id, body) => post(tab, id, 'activity', JSON.stringify({ historyVersion: 0, ...body }));
export const open = (tab, id) => activity(tab, id, { opened: true });
export const moveTo = (tab, id, page) => activity(tab, id, { page, movedAt: Date.now() });

// Waits until extraction has settled for this many documents, whatever the outcome.
export async function waitForMetadata(tab, count) {
  await expect.poll(async () => (await summaries(tab)).filter((copy) => copy.metadata !== 'processing').length, longWait).toBe(count);
}
