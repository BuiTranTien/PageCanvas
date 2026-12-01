import { expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { longWait } from './pdf-fixtures.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const ready = (url) => expect.poll(() => fetch(url).then((response) => response.status, () => 0), longWait);
// Set PAGECANVAS_TEST_SERVER_OUTPUT=1 to see the output of servers that specs start themselves.
const output = process.env.PAGECANVAS_TEST_SERVER_OUTPUT ? 'inherit' : 'ignore';

async function killAndWait(child) {
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill('SIGKILL');
  await exited;
}

// A PageCanvas server owned by one spec file, on its own port and temporary SQLite file, so the
// file can restart it mid-job or point it at its own illustration provider.
export async function ownServer({ port, providerPort, env = {} }) {
  const directory = await mkdtemp(path.join(tmpdir(), 'pagecanvas-'));
  const database = path.join(directory, 'library.sqlite');
  let child;
  const server = {
    url: 'http://127.0.0.1:' + port,
    async start() {
      child = spawn(process.execPath, [path.join(root, 'server.js')], {
        env: {
          ...process.env, PORT: String(port), PAGECANVAS_DB: database,
          CLOUDFLARE_ACCOUNT_ID: 'test-account', CLOUDFLARE_API_TOKEN: 'test-token',
          CLOUDFLARE_API_BASE_URL: 'http://127.0.0.1:' + providerPort, ...env,
        },
        stdio: output,
      });
      await ready(server.url + '/api/session').toBe(401);
    },
    async stop() {
      if (!child) return;
      await killAndWait(child);
      child = undefined;
    },
    // Ends one browser session on the server while its cookie stays in the browser, as when a
    // session expires: the next request carrying it is rejected with 401.
    expireSession(token) {
      const db = new DatabaseSync(database, { timeout: 5000 });
      try {
        const digest = createHash('sha256').update(token).digest('hex');
        db.prepare('UPDATE sessions SET expires = 0 WHERE token = ?').run(digest);
      } finally {
        db.close();
      }
    },
    // Stops the server and deletes its temporary database.
    async discard() {
      await server.stop();
      await rm(directory, { recursive: true, force: true, maxRetries: 5 });
    },
  };
  await server.start();
  return server;
}

// The Vite development server (React StrictMode included), proxying the API to a backend port.
export async function viteDevServer({ port, backendPort }) {
  const child = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), '--port', String(port), '--strictPort'], {
    cwd: root, env: { ...process.env, PORT: String(backendPort) }, stdio: output,
  });
  await ready(`http://localhost:${port}/`).toBe(200);
  return {
    url: 'http://localhost:' + port,
    stop: () => killAndWait(child),
  };
}

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';

// A stand-in for Cloudflare Workers AI that holds every image request until the test answers it.
// Page text containing "fox" is eligible for an illustration; anything else is skipped.
export async function controlledProvider(port) {
  const held = { classify: [], image: [] };
  const provider = {
    held,
    holdClassify: false,
    imageRequests: 0,
    // How many requests of that kind are waiting for an answer.
    waiting: (kind) => held[kind].length,
    // Answers the oldest held request of that kind with 'ok' or 'fail'.
    async release(kind, outcome) {
      await expect.poll(() => held[kind].length, longWait).toBeGreaterThan(0);
      held[kind].shift()(outcome);
    },
    // Fails every unanswered request, for example between tests or after a restart.
    failPending() {
      for (const resolve of [...held.classify.splice(0), ...held.image.splice(0)]) resolve('fail');
    },
    async close() {
      provider.failPending();
      http.closeAllConnections();
      await new Promise((resolve) => http.close(resolve));
    },
  };
  const hold = (kind) => new Promise((resolve) => held[kind].push(resolve));
  const http = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    response.setHeader('Content-Type', 'application/json');
    if (request.url.endsWith('/llama-3.3-70b-instruct-fp8-fast')) {
      if (provider.holdClassify) await hold('classify');
      const eligible = /fox/.test(body.messages.find((message) => message.role === 'user').content);
      response.end(JSON.stringify({ success: true, result: { response: { eligible, prompt: eligible ? 'A fox' : '' } } }));
    } else if (request.url.endsWith('/flux-1-schnell')) {
      provider.imageRequests += 1;
      const outcome = await hold('image');
      response.end(JSON.stringify(outcome === 'ok' ? { success: true, result: { image: png } } : { success: false }));
    } else {
      response.writeHead(404);
      response.end('{}');
    }
  });
  await new Promise((resolve) => http.listen(port, '127.0.0.1', resolve));
  return provider;
}
