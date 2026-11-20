import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  testMatch: ['staff-onboarding.fullstack.spec.ts'],
  outputDir: process.env.ONBOARDING_EVIDENCE_DIR ?? './test-results/staff-onboarding',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  use: {
    baseURL: process.env.FULLSTACK_BASE_URL ?? 'http://127.0.0.1:4182',
    locale: 'ar-EG',
    // Invitation tokens and entered credentials must not enter browser artifacts.
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
})
