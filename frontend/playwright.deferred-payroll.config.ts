import { defineConfig } from '@playwright/test'
import baseConfig from './playwright.config'

export default defineConfig(baseConfig, {
  testMatch: '**/deferred-payroll.spec.ts',
  outputDir: './test-results/deferred-payroll',
})
