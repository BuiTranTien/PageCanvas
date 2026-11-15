import { defineConfig } from '@playwright/test';

const port = process.env.PAGECANVAS_TEST_PORT || '4186';
const baseURL = 'http://127.0.0.1:' + port;
// A second real server runs PDF metadata extraction slowly with a small bound so tests can observe it.
const metadataPort = process.env.PAGECANVAS_METADATA_TEST_PORT || '4187';
const metadataURL = 'http://127.0.0.1:' + metadataPort;
const env = { PAGECANVAS_DB: ':memory:', CLOUDFLARE_ACCOUNT_ID: 'test-account', CLOUDFLARE_API_TOKEN: 'test-token', CLOUDFLARE_API_BASE_URL: 'http://127.0.0.1:4191' };

export default defineConfig({
  use: {
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
  },
  projects: [
    { name: 'app', testIgnore: /metadata.*\.spec\.js/, use: { baseURL } },
    { name: 'metadata', testMatch: /metadata.*\.spec\.js/, use: { baseURL: metadataURL } },
  ],
  webServer: [
    { command: 'npm run build && node server.js', env: { ...env, PORT: port }, url: baseURL },
    {
      command: 'node server.js',
      env: { ...env, PORT: metadataPort, PAGECANVAS_METADATA_CONCURRENCY: '2', PAGECANVAS_METADATA_DELAY_MS: '1500' },
      url: metadataURL,
    },
  ],
});
