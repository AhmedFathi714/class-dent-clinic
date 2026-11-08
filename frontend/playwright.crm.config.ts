import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  outputDir: './test-results/crm-fullstack',
  testMatch: 'crm-call-center.fullstack.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  use: {
    baseURL: process.env.FULLSTACK_BASE_URL ?? 'http://127.0.0.1:4178',
    locale: 'ar-EG',
    trace: 'retain-on-failure',
  },
})
