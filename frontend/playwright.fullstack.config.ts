import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  outputDir: './test-results/fullstack-finance',
  testMatch: ['fullstack-finance-gate.spec.ts', 'fullstack-reports-gate.spec.ts'],
  fullyParallel: false,
  workers: 1,
  retries: 0,
  use: {
    baseURL: process.env.FULLSTACK_BASE_URL ?? 'http://127.0.0.1:4174',
    locale: 'ar-EG',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: process.env.FULLSTACK_RECORD_VIDEO === 'true' ? 'on' : 'off',
  },
})
