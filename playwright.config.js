import { defineConfig } from '@playwright/test';

export default defineConfig({
  use: {
    baseURL: 'http://127.0.0.1:4186',
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
  },
  webServer: {
    command: 'node server.js',
    env: { PORT: '4186', PAGECANVAS_DB: ':memory:', CLOUDFLARE_ACCOUNT_ID: 'test-account', CLOUDFLARE_API_TOKEN: 'test-token', CLOUDFLARE_API_BASE_URL: 'http://127.0.0.1:4191' },
    port: 4186,
  },
});
