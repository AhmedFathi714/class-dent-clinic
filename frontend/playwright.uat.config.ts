import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  testMatch: ['persistent-uat.spec.ts', 'connected-operations.uat.spec.ts', 'confirmed-billing-uat.spec.ts', 'catalog-v2-uat.spec.ts', 'human-uat-role-logins.spec.ts', 'human-uat-doctor-hours.spec.ts', 'dental-chart-human-uat.spec.ts'],
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  use: {
    baseURL: 'http://127.0.0.1:5188',
    locale: 'ar-EG',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
})
