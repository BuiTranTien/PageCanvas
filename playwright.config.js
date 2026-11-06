import { defineConfig } from '@playwright/test';

export default defineConfig({
  use: {
    baseURL: 'http://127.0.0.1:4186',
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
  },
  webServer: {
    command: 'node server.js',
    env: { PORT: '4186', PAGECANVAS_DB: ':memory:', OPENAI_API_KEY: 'test-key', OPENAI_BASE_URL: 'http://127.0.0.1:4191' },
    port: 4186,
  },
});
