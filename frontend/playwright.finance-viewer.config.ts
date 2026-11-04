import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  testMatch: 'finance-viewer.fullstack.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 45_000,
  use: {
    baseURL: process.env.FINANCE_VIEWER_BASE_URL ?? 'http://127.0.0.1:4181',
    locale: 'ar-EG',
    trace: 'retain-on-failure',
  },
})
