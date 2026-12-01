import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { createIllustrations } from './illustrations.js';
import { createMetadata } from './metadata.js';

const deriveKey = promisify(scrypt);
const db = new DatabaseSync(process.env.PAGECANVAS_DB || 'pagecanvas.sqlite', { timeout: 5000 });
db.exec(`
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, password BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES accounts(id), expires INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS pdfs (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES accounts(id),
    name TEXT NOT NULL, digest TEXT NOT NULL, bytes BLOB NOT NULL, UNIQUE(owner, digest)
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS saved_pdfs (
    pdf_id TEXT PRIMARY KEY REFERENCES pdfs(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS reading_activity (
    pdf_id TEXT PRIMARY KEY REFERENCES pdfs(id) ON DELETE CASCADE,
    last_opened INTEGER,
    page INTEGER NOT NULL DEFAULT 1,
    moved_at REAL NOT NULL DEFAULT 0
  );
`);

if (!db.prepare('PRAGMA table_info(pdfs)').all().some((column) => column.name === 'history_version')) {
  db.exec('ALTER TABLE pdfs ADD COLUMN history_version INTEGER NOT NULL DEFAULT 0');
}
const illustrations = createIllustrations(db);
const metadata = createMetadata(db, {
  concurrency: Number(process.env.PAGECANVAS_METADATA_CONCURRENCY) || 2,
  delay: Number(process.env.PAGECANVAS_METADATA_DELAY_MS) || 0,
});

const assetTypes = {
  css: 'text/css', js: 'text/javascript', mjs: 'text/javascript',
  wasm: 'application/wasm', svg: 'image/svg+xml', png: 'image/png',
};
const maxPdfBytes = 25 * 1024 * 1024;
const sessionSeconds = 7 * 24 * 60 * 60;
const digest = (value) => createHash('sha256').update(value).digest('hex');

function send(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

async function readBody(request, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      request.resume();
      throw Object.assign(new Error('Dữ liệu vượt quá giới hạn.'), { status: 413 });
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function setSessionCookie(response, token, maxAge) {
  const secure = process.env.PAGECANVAS_SECURE_COOKIE === '1' ? '; Secure' : '';
  response.setHeader('Set-Cookie', `session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`);
}

async function authenticate(request, response, register) {
  let fields;
  try {
    fields = JSON.parse(await readBody(request, 4096));
  } catch (error) {
    if (error.status) throw error;
    return send(response, 400, { error: 'Thông tin tài khoản không hợp lệ.' });
  }
  const email = typeof fields?.email === 'string' ? fields.email.trim().toLowerCase() : '';
  const password = fields?.password;
  if (email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ||
      typeof password !== 'string' || password.length < 8 || password.length > 256) {
    return send(response, 400, { error: 'Hãy nhập email hợp lệ và mật khẩu từ 8 đến 256 ký tự.' });
  }

  let account = db.prepare('SELECT * FROM accounts WHERE email = ?').get(email);
  const salt = account?.salt ?? randomBytes(16).toString('hex');
  const key = await deriveKey(password, salt, 64);
  if (register) {
    account = { id: randomUUID() };
    const inserted = db.prepare('INSERT INTO accounts (id, email, salt, password) VALUES (?, ?, ?, ?) ON CONFLICT(email) DO NOTHING')
      .run(account.id, email, salt, key);
    if (!inserted.changes) return send(response, 409, { error: 'Email đã có tài khoản.' });
  } else if (!account || !timingSafeEqual(key, account.password)) {
    return send(response, 401, { error: 'Email hoặc mật khẩu không đúng.' });
  }

  const token = randomBytes(32).toString('hex');
  db.prepare('DELETE FROM sessions WHERE expires <= ?').run(Date.now());
  db.prepare('INSERT INTO sessions (token, owner, expires) VALUES (?, ?, ?)').run(digest(token), account.id, Date.now() + sessionSeconds * 1000);
  setSessionCookie(response, token, sessionSeconds);
  send(response, 200, { email, maxPdfBytes });
}

async function handle(request, response) {
  const url = new URL(request.url, 'http://localhost');
  const { pathname } = url;
  const { method } = request;
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data: blob:; frame-ancestors 'none'");
  if (method === 'GET' && !pathname.startsWith('/api/') && pathname !== '/api') {
    const shell = pathname === '/' || pathname === '/library' || (pathname === '/read' || pathname.startsWith('/read/'));
    const asset = /^\/assets\/[\w.-]+\.([\w]+)$/.exec(pathname);
    const resource = /^\/pdf-resources\/(?:cmaps|standard_fonts|wasm|iccs)\/[\w.-]+\.(bcmap|pfb|ttf|wasm|js|icc)$/.exec(pathname);
    if (!shell && !asset && !resource) return send(response, 404, { error: 'Không tìm thấy.' });
    const content = await readFile(new URL('dist' + (shell ? '/index.html' : pathname), import.meta.url)).catch((error) => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (!content) return send(response, 404, { error: 'Không tìm thấy.' });
    const type = shell ? 'text/html; charset=utf-8' : assetTypes[(asset || resource)[1]] || 'application/octet-stream';
    response.writeHead(200, { 'Content-Type': type });
    return response.end(content);
  }

  if (method === 'POST' && request.headers['x-pagecanvas'] !== '1') {
    return send(response, 403, { error: 'Yêu cầu không hợp lệ.' });
  }
  if (method === 'POST' && ['/api/register', '/api/login'].includes(pathname)) {
    return authenticate(request, response, pathname === '/api/register');
  }

  const token = request.headers.cookie?.match(/(?:^|;\s*)session=([a-f0-9]{64})(?:;|$)/)?.[1];
  const session = token && db.prepare(`
    SELECT sessions.owner, accounts.email FROM sessions JOIN accounts ON accounts.id = sessions.owner
    WHERE token = ? AND expires > ?
  `).get(digest(token), Date.now());
  if (!session) return send(response, 401, { error: 'Hãy đăng nhập.' });

  if (method === 'GET' && pathname === '/api/session') {
    return send(response, 200, { email: session.email, maxPdfBytes });
  }
  if (method === 'POST' && pathname === '/api/logout') {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(digest(token));
    setSessionCookie(response, '', 0);
    return send(response, 200, {});
  }
  if (method === 'GET' && pathname === '/api/pdfs') {
    const copies = db.prepare(`
      SELECT pdfs.id, name, last_opened AS lastOpened, saved_pdfs.pdf_id IS NOT NULL AS saved,
        reading_activity.page AS position,
        pages, thumbnail IS NOT NULL AS hasThumbnail, COALESCE(failed, 0) AS failed
      FROM pdfs LEFT JOIN reading_activity ON reading_activity.pdf_id = pdfs.id
      LEFT JOIN saved_pdfs ON saved_pdfs.pdf_id = pdfs.id
      LEFT JOIN pdf_metadata ON pdf_metadata.pdf_id = pdfs.id
      WHERE owner = ? ORDER BY name, pdfs.id
    `).all(session.owner);
    metadata.backfill(copies);
    return send(response, 200, copies.map(({ hasThumbnail, failed, ...copy }) => ({
      ...copy,
      thumbnail: hasThumbnail ? `/api/pdfs/${copy.id}/thumbnail` : null,
      metadata: metadata.status({ id: copy.id, pages: copy.pages, hasThumbnail, failed }),
    })));
  }
  if (method === 'POST' && pathname === '/api/pdfs') {
    const name = url.searchParams.get('name')?.trim();
    const bytes = await readBody(request, maxPdfBytes);
    if (!name || name.length > 255 || !bytes.subarray(0, 1024).includes('%PDF-')) {
      return send(response, 400, { error: 'Tệp PDF không hợp lệ.' });
    }

    const hash = digest(bytes);
    const inserted = db.prepare('INSERT INTO pdfs (id, owner, name, digest, bytes) VALUES (?, ?, ?, ?, ?) ON CONFLICT(owner, digest) DO NOTHING')
      .run(randomUUID(), session.owner, name, hash, bytes);
    const copy = db.prepare('SELECT id FROM pdfs WHERE owner = ? AND digest = ?').get(session.owner, hash);
    if (inserted.changes) metadata.schedule(copy.id);
    return send(response, 200, { ...copy, duplicate: !inserted.changes });
  }

  const illustrationPage = pathname.match(/^\/api\/pdfs\/([a-f0-9-]{36})\/pages\/([1-9]\d*)\/illustration(\/image)?$/);
  if (illustrationPage && (method === 'GET' || method === 'POST')) {
    const [, pdfId, pageText, imagePath] = illustrationPage;
    const page = Number(pageText);
    if (!Number.isSafeInteger(page)) return send(response, 400, { error: 'Trang không hợp lệ.' });
    const copy = db.prepare('SELECT id FROM pdfs WHERE id = ? AND owner = ?').get(pdfId, session.owner);
    if (!copy) return send(response, 404, { error: 'Không tìm thấy PDF.', code: 'document_unavailable' });
    if (method === 'GET' && imagePath) {
      const image = illustrations.image(pdfId, page);
      if (!image) return send(response, 404, { error: 'Không tìm thấy minh họa.' });
      response.writeHead(200, { 'Content-Type': image[0] === 255 ? 'image/jpeg' : 'image/png' });
      return response.end(image);
    }
    if (imagePath) return send(response, 405, { error: 'Yêu cầu không hợp lệ.' });
    let result = illustrations.get(pdfId, page);
    if (method === 'POST') {
      const action = (await readBody(request, 16)).toString();
      const copyBytes = db.prepare('SELECT bytes FROM pdfs WHERE id = ? AND owner = ?').get(pdfId, session.owner);
      if (!copyBytes) return send(response, 404, { error: 'Không tìm thấy PDF.', code: 'document_unavailable' });
      const { bytes } = copyBytes;
      result = action === 'retry' ? illustrations.retry(pdfId, page, bytes) : illustrations.open(pdfId, page, bytes);
    }
    if (!result) return send(response, 404, { error: 'Không tìm thấy minh họa.' });
    return send(response, 200, { status: result.status, hasImage: Boolean(result.hasImage) });
  }

  const thumbnailId = pathname.match(/^\/api\/pdfs\/([a-f0-9-]{36})\/thumbnail$/)?.[1];
  if (method === 'GET' && thumbnailId) {
    const thumbnail = metadata.thumbnail(thumbnailId, session.owner);
    if (!thumbnail) return send(response, 404, { error: 'Không tìm thấy ảnh xem trước.' });
    // Revalidate on every use so another account on this browser can never be served a cached copy.
    const etag = `"${digest(thumbnail)}"`;
    const headers = { 'Cache-Control': 'private, no-cache', ETag: etag };
    if (request.headers['if-none-match'] === etag) {
      response.writeHead(304, headers);
      return response.end();
    }
    response.writeHead(200, { ...headers, 'Content-Type': 'image/png' });
    return response.end(thumbnail);
  }

  const id = pathname.match(/^\/api\/pdfs\/([a-f0-9-]{36})$/)?.[1];
  const deleteId = pathname.match(/^\/api\/pdfs\/([a-f0-9-]{36})\/delete$/)?.[1];
  if (method === 'POST' && deleteId) {
    const removed = db.prepare('DELETE FROM pdfs WHERE id = ? AND owner = ?').run(deleteId, session.owner);
    if (!removed.changes) return send(response, 404, { error: 'Không tìm thấy PDF.' });
    return send(response, 200, {});
  }
  const retryId = pathname.match(/^\/api\/pdfs\/([a-f0-9-]{36})\/retry-metadata$/)?.[1];
  if (method === 'POST' && retryId) {
    const status = metadata.retry(retryId, session.owner);
    if (!status) return send(response, 404, { error: 'Không tìm thấy PDF.' });
    return send(response, 200, { metadata: status });
  }
  const savedId = pathname.match(/^\/api\/pdfs\/([a-f0-9-]{36})\/save$/)?.[1];
  if (method === 'POST' && savedId) {
    const saved = (await readBody(request, 16)).toString();
    if (saved !== 'true' && saved !== 'false') {
      return send(response, 400, { error: 'Trạng thái lưu không hợp lệ.' });
    }
    const copy = db.prepare('SELECT id FROM pdfs WHERE id = ? AND owner = ?').get(savedId, session.owner);
    if (!copy) return send(response, 404, { error: 'Không tìm thấy PDF.' });
    if (saved === 'true') {
      db.prepare('INSERT INTO saved_pdfs (pdf_id) VALUES (?) ON CONFLICT(pdf_id) DO NOTHING').run(copy.id);
    } else {
      db.prepare('DELETE FROM saved_pdfs WHERE pdf_id = ?').run(copy.id);
    }
    return send(response, 200, {});
  }

  const historyId = pathname.match(/^\/api\/pdfs\/([a-f0-9-]{36})\/clear-history$/)?.[1];
  if (method === 'POST' && historyId) {
    const copy = db.prepare('SELECT id FROM pdfs WHERE id = ? AND owner = ?').get(historyId, session.owner);
    if (!copy) return send(response, 404, { error: 'Không tìm thấy PDF.' });
    db.exec('BEGIN');
    try {
      db.prepare('UPDATE pdfs SET history_version = history_version + 1 WHERE id = ?').run(copy.id);
      db.prepare('DELETE FROM reading_activity WHERE pdf_id = ?').run(copy.id);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return send(response, 200, {});
  }

  const activityId = pathname.match(/^\/api\/pdfs\/([a-f0-9-]{36})\/activity$/)?.[1];
  if (method === 'POST' && activityId) {
    const body = await readBody(request, 1024);
    let activity;
    try {
      activity = JSON.parse(body);
    } catch {
      return send(response, 400, { error: 'Hoạt động đọc không hợp lệ.' });
    }
    const copy = db.prepare('SELECT id, history_version FROM pdfs WHERE id = ? AND owner = ?').get(activityId, session.owner);
    if (!copy) return send(response, 404, { error: 'Không tìm thấy PDF.' });
    if (activity?.historyVersion !== copy.history_version) return send(response, 200, {});
    if (activity?.opened === true) {
      const { lastOpened } = db.prepare(`
        INSERT INTO reading_activity (pdf_id, last_opened) VALUES (?, ?)
        ON CONFLICT(pdf_id) DO UPDATE SET last_opened = MAX(COALESCE(last_opened, 0), excluded.last_opened)
        RETURNING last_opened AS lastOpened
      `).get(copy.id, Date.now());
      return send(response, 200, { lastOpened });
    }
    const { page, movedAt } = activity ?? {};
    if (!Number.isSafeInteger(page) || page < 1 || !Number.isFinite(movedAt) || movedAt <= 0) {
      return send(response, 400, { error: 'Vị trí đọc không hợp lệ.' });
    }
    db.prepare(`
      INSERT INTO reading_activity (pdf_id, page, moved_at) VALUES (?, ?, ?)
      ON CONFLICT(pdf_id) DO UPDATE SET page = excluded.page, moved_at = excluded.moved_at
      WHERE excluded.moved_at >= reading_activity.moved_at
    `).run(copy.id, page, Math.min(movedAt, Date.now()));
    return send(response, 200, {});
  }
  if (method === 'GET' && id) {
    const copy = db.prepare(`
      SELECT name, bytes, history_version, COALESCE(page, 1) AS page
      FROM pdfs LEFT JOIN reading_activity ON reading_activity.pdf_id = pdfs.id
      WHERE pdfs.id = ? AND owner = ?
    `).get(id, session.owner);
    if (!copy) return send(response, 404, { error: 'Không tìm thấy PDF.' });
    // The filename is percent-encoded because header values cannot carry arbitrary Unicode.
    response.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment',
      'X-Reading-Page': copy.page, 'X-History-Version': copy.history_version,
      'X-PDF-Name': encodeURIComponent(copy.name) });
    return response.end(copy.bytes);
  }
  send(response, 404, { error: 'Không tìm thấy.' });
}

createServer((request, response) => {
  handle(request, response).catch((error) => {
    if (!error.status) console.error(error);
    if (!response.headersSent) {
      send(response, error.status || 500, { error: error.status ? error.message : 'Đã xảy ra lỗi. Vui lòng thử lại.' });
    } else {
      response.destroy();
    }
  });
}).listen(Number(process.env.PORT || 3000), process.env.HOST || '127.0.0.1');
