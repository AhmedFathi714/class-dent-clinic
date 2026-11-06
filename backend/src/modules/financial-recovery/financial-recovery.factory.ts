import type { FinanceService } from '../finance/application/finance.service'
import type { SupplierService } from '../suppliers/application/supplier.service'
import { createApplicationClock } from '../../shared/time/application-clock'
import { FinancialRecoveryRepository } from './financial-recovery.repository'
import { FinancialRecoveryService, type FinancialRecoveryCommandAdapter } from './financial-recovery.service'

export function createFinancialRecoveryModule(finance: FinanceService, suppliers: SupplierService) {
  const patientAdapter: FinancialRecoveryCommandAdapter = {
    prepare: (context, input) => finance.prepareRecoveryCommand(context, input),
    execute: (context, input) => finance.executeRecoveryCommand(context, input),
    verify: (context, input) => finance.verifyRecoveryCommand(context, input),
  }
  const supplierAdapter: FinancialRecoveryCommandAdapter = {
    prepare: (context, input) => suppliers.prepareRecoveryCommand(context, input),
    execute: (context, input) => suppliers.executeRecoveryCommand(context, input),
    verify: (context, input) => suppliers.verifyRecoveryCommand(context, input),
  }
  return new FinancialRecoveryService(
    new FinancialRecoveryRepository(),
    { PATIENT: patientAdapter, SUPPLIER: supplierAdapter },
    createApplicationClock(),
  )
}
