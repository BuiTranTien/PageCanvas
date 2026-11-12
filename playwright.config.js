import { defineConfig } from '@playwright/test';

const port = process.env.PAGECANVAS_TEST_PORT || '4186';
const baseURL = 'http://127.0.0.1:' + port;

export default defineConfig({
  use: {
    baseURL,
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
  },
  webServer: {
    command: 'npm run build && node server.js',
    env: { PORT: port, PAGECANVAS_DB: ':memory:', CLOUDFLARE_ACCOUNT_ID: 'test-account', CLOUDFLARE_API_TOKEN: 'test-token', CLOUDFLARE_API_BASE_URL: 'http://127.0.0.1:4191' },
    url: baseURL,
  },
});
