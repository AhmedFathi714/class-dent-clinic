import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  outputDir: './test-results/fullstack-documents',
  testMatch: 'fullstack-documents-gate.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  use: {
    baseURL: process.env.FULLSTACK_BASE_URL ?? 'http://127.0.0.1:4175',
    locale: 'ar-EG',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
})
