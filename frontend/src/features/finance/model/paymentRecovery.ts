export type RecoverableFinancialOperation = 'PAYMENT' | 'PREPAYMENT' | 'CREDIT_APPLICATION'

export interface PendingFinancialCommand {
  operationType: RecoverableFinancialOperation
  createdAt: string
  command: Record<string, unknown> & {
    patientId: string
    branchId: string
    idempotencyKey: string
  }
}

export function financialCommandIdentity(envelopeId: string) {
  return `financial-recovery:${envelopeId}`
}

export function isFinancialResponseCurrent(
  currentAuthorizationScope: string,
  currentCommandIdentity: string | null,
  requestAuthorizationScope: string,
  requestCommandIdentity: string,
) {
  return currentAuthorizationScope === requestAuthorizationScope &&
    currentCommandIdentity === requestCommandIdentity
}
