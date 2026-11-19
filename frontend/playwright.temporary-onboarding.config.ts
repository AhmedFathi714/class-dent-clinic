import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: './e2e', testMatch: ['temporary-onboarding.fullstack.spec.ts'],
  outputDir: process.env.ONBOARDING_EVIDENCE_DIR ?? './test-results/temporary-onboarding',
  workers: 1, retries: 0, timeout: 120_000,
  use: { baseURL: process.env.FULLSTACK_BASE_URL ?? 'http://127.0.0.1:5210', locale: 'ar-EG', trace: 'off', screenshot: 'off', video: 'off' },
})
