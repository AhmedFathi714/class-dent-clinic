import { defineConfig } from '@playwright/test'
import baseConfig from './playwright.config'

export default defineConfig(baseConfig, {
  testIgnore: [
    '**/deferred-payroll.spec.ts',
    '**/crm-call-center.fullstack.spec.ts',
    '**/persistent-uat.spec.ts',
    '**/connected-operations.uat.spec.ts',
    '**/confirmed-billing-uat.spec.ts',
    '**/catalog-v2-uat.spec.ts',
    '**/human-uat-role-logins.spec.ts',
    '**/human-uat-doctor-hours.spec.ts',
    '**/dental-chart-human-uat.spec.ts',
    '**/fullstack-clinic-lifecycle-gate.spec.ts',
    '**/fullstack-documents-gate.spec.ts',
    '**/fullstack-finance-gate.spec.ts',
    '**/fullstack-reports-gate.spec.ts',
    '**/finance-viewer.fullstack.spec.ts',
    '**/supplier-payments-phase-b.spec.ts',
    '**/ortho-e2e-001.spec.ts',
    '**/fiber-post-fullstack.spec.ts',
    '**/operational-ui.fullstack.spec.ts',
    '**/operational-recovery.fullstack.spec.ts',
  ],
  outputDir: './test-results/v1-release',
})
