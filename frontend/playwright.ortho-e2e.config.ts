import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  outputDir: './test-results/ortho-e2e',
  testMatch: ['ortho-e2e-001.spec.ts', 'fiber-post-fullstack.spec.ts'],
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 300_000,
  use: {
    baseURL: process.env.ORTHO_E2E_BASE_URL ?? 'http://127.0.0.1:4177',
    locale: 'ar-EG',
    actionTimeout: 10_000,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
})
