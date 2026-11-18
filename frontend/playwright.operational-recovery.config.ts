import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e', testMatch: 'operational-recovery.fullstack.spec.ts',
  outputDir: `${process.env.RECOVERY_ARTIFACT_DIR ?? './test-results/operational-recovery'}/${process.env.RECOVERY_PHASE ?? 'unconfigured'}`, workers: 1, retries: 0,
  use: { baseURL: process.env.RECOVERY_BASE_URL, locale: 'ar-EG', viewport: { width: 1366, height: 768 }, screenshot: 'only-on-failure' },
})
