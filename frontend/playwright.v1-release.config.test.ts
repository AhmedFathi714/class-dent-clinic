import { describe, expect, it } from 'vitest'
import config from './playwright.v1-release.config'

describe('active V1 Playwright scope', () => {
  it('separates deferred, persistent-UAT and guarded full-stack suites', () => {
    const ignored = Array.isArray(config.testIgnore) ? config.testIgnore : [config.testIgnore]

    expect(ignored).toEqual([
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
    ])
  })
})
