import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  outputDir: './test-results/fullstack-lifecycle',
  testMatch: ['confirmed-billing-uat.spec.ts', 'fullstack-clinic-lifecycle-gate.spec.ts'],
  fullyParallel: false,
  workers: 1,
  retries: 0,
  use: {
    baseURL: process.env.FULLSTACK_BASE_URL ?? 'http://127.0.0.1:4176',
    locale: 'ar-EG',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
})
