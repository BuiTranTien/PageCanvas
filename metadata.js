import { createCanvas } from '@napi-rs/canvas';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { fileURLToPath } from 'node:url';

const thumbnailWidth = 320;
// Bound the work one PDF can cost: a maximum thumbnail height and a time limit per extraction.
const maxThumbnailHeight = 960;
const extractionTimeoutMs = 60_000;
// A library visit queues at most this many of the owner's unfinished documents at a time.
const backfillBatchSize = 3;
const resource = (directory) => fileURLToPath(new URL('./node_modules/pdfjs-dist/' + directory + '/', import.meta.url)).replaceAll('\\', '/');

// Reads the page count and renders the first page. The two results succeed or fail independently.
async function extract(bytes, keep) {
  const task = getDocument({
    data: Uint8Array.from(bytes),
    isEvalSupported: false,
    cMapUrl: resource('cmaps'),
    standardFontDataUrl: resource('standard_fonts'),
  });
  const timer = setTimeout(() => void task.destroy().catch(() => {}), extractionTimeoutMs);
  try {
    const document = await task.promise;
    keep({ pages: document.numPages });
    const page = await document.getPage(1);
    const { width, height } = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.min(thumbnailWidth / width, maxThumbnailHeight / height) });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    const context = canvas.getContext('2d');
    context.fillStyle = 'white';
    context.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvas, canvasContext: context, viewport }).promise;
    keep({ thumbnail: canvas.toBuffer('image/png'), failed: 0 });
  } finally {
    clearTimeout(timer);
    await task.destroy();
  }
}

/**
 * Derives and stores each stored PDF's page count and first-page thumbnail after upload. Work waits in memory
 * and runs with bounded concurrency; only results are durable, so interrupted work is simply missing.
 */
export function createMetadata(db, { concurrency = 2, delay = 0 } = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS pdf_metadata (
      pdf_id TEXT PRIMARY KEY REFERENCES pdfs(id) ON DELETE CASCADE,
      pages INTEGER, thumbnail BLOB, failed INTEGER NOT NULL DEFAULT 0
    );
  `);
  const waiting = [];
  const pending = new Set();
  let running = 0;

  function store(id, values) {
    const columns = Object.keys(values);
    db.prepare(`
      INSERT INTO pdf_metadata (pdf_id, ${columns.join(', ')}) VALUES (?, ${columns.map(() => '?').join(', ')})
      ON CONFLICT(pdf_id) DO UPDATE SET ${columns.map((column) => `${column} = excluded.${column}`).join(', ')}
    `).run(id, ...columns.map((column) => values[column]));
  }

  async function produce(id) {
    const copy = db.prepare('SELECT bytes FROM pdfs WHERE id = ?').get(id);
    if (!copy) return;
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    // Keep whatever succeeded even if a later step fails; a deleted PDF rejects the write through its foreign key.
    const keep = (values) => store(id, values);
    try {
      await extract(copy.bytes, keep);
    } catch (error) {
      // A PDF deleted while it was processed has nothing left to record.
      if (!db.prepare('SELECT 1 FROM pdfs WHERE id = ?').get(id)) return;
      console.error('PDF metadata extraction failed:', error.message);
      store(id, { failed: 1 });
    }
  }

  function status({ id, pages, hasThumbnail, failed }) {
    if (pending.has(id)) return 'processing';
    if (failed) return 'failed';
    return pages != null && hasThumbnail ? 'ready' : 'missing';
  }

  function drain() {
    while (running < concurrency && waiting.length) {
      const id = waiting.shift();
      running++;
      produce(id).catch((error) => console.error('PDF metadata processing failed:', error.message)).finally(() => {
        running--;
        pending.delete(id);
        drain();
      });
    }
  }

  return {
    schedule(id) {
      if (pending.has(id)) return;
      pending.add(id);
      waiting.push(id);
      drain();
    },
    status,
    /**
     * Queues the owner's never-processed or interrupted documents, a small batch per request: an open library
     * keeps refreshing while work remains, so it drains the backlog without flooding the queue.
     */
    backfill(ownerRows) {
      const queued = ownerRows.filter((row) => pending.has(row.id)).length;
      ownerRows.filter((row) => status(row) === 'missing').slice(0, Math.max(0, backfillBatchSize - queued))
        .forEach((row) => this.schedule(row.id));
    },
    /** Requeues one recorded failure on the owner's explicit request. Returns the status, or undefined if not theirs. */
    retry(id, owner) {
      const row = db.prepare(`
        SELECT pdfs.id, pages, thumbnail IS NOT NULL AS hasThumbnail, COALESCE(failed, 0) AS failed
        FROM pdfs LEFT JOIN pdf_metadata ON pdf_metadata.pdf_id = pdfs.id WHERE pdfs.id = ? AND owner = ?
      `).get(id, owner);
      if (!row) return undefined;
      if (status(row) === 'failed') this.schedule(id);
      return status(row);
    },
    thumbnail(id, owner) {
      return db.prepare(`
        SELECT thumbnail FROM pdf_metadata JOIN pdfs ON pdfs.id = pdf_metadata.pdf_id
        WHERE pdfs.id = ? AND owner = ? AND thumbnail IS NOT NULL
      `).get(id, owner)?.thumbnail;
    },
  };
}
