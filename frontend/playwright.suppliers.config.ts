import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  outputDir: './test-results/supplier-payments-phase-b',
  testMatch: ['supplier-payments-phase-b.spec.ts'],
  fullyParallel: false,
  workers: 1,
  retries: 0,
  use: {
    baseURL: process.env.SUPPLIER_PHASE_B_BASE_URL ?? 'http://127.0.0.1:4177',
    locale: 'ar-EG',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
})
