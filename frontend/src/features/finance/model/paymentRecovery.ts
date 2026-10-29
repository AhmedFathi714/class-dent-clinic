export type RecoverableFinancialOperation = 'PAYMENT' | 'PREPAYMENT' | 'CREDIT_APPLICATION'

export interface FinancialCommandScope {
  userId: string
  clinicId: string
  patientId: string
  branchId: string
}

export interface PendingFinancialCommand {
  operationType: RecoverableFinancialOperation
  createdAt: string
  command: Record<string, unknown> & {
    patientId: string
    branchId: string
    idempotencyKey: string
  }
}

const PREFIX = 'classdent:pending-finance:'

export function pendingFinancialCommandKey(
  scope: FinancialCommandScope,
) {
  return `${PREFIX}${scope.userId}:${scope.clinicId}:${scope.patientId}:${scope.branchId}`
}

export function financialCommandIdentity(
  scope: FinancialCommandScope,
  pending: PendingFinancialCommand,
) {
  return `${pendingFinancialCommandKey(scope)}:${pending.operationType}:${pending.command.idempotencyKey}`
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

export function savePendingFinancialCommand(
  storage: Storage,
  scope: FinancialCommandScope,
  pending: PendingFinancialCommand,
) {
  storage.setItem(pendingFinancialCommandKey(scope), JSON.stringify(pending))
}

export function loadPendingFinancialCommand(
  storage: Storage,
  scope: FinancialCommandScope,
): PendingFinancialCommand | null {
  const value = storage.getItem(pendingFinancialCommandKey(scope))
  if (!value) return null
  try {
    const pending = JSON.parse(value) as PendingFinancialCommand
    if (
      !['PAYMENT', 'PREPAYMENT', 'CREDIT_APPLICATION'].includes(pending.operationType) ||
      !pending.createdAt ||
      !pending.command ||
      pending.command.patientId !== scope.patientId ||
      pending.command.branchId !== scope.branchId ||
      typeof pending.command.idempotencyKey !== 'string' ||
      !pending.command.idempotencyKey
    ) return null
    return pending
  } catch {
    return null
  }
}

export function removePendingFinancialCommand(
  storage: Storage,
  scope: FinancialCommandScope,
) {
  storage.removeItem(pendingFinancialCommandKey(scope))
}

export function clearPendingFinancialCommands(storage: Storage) {
  const keys: string[] = []
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index)
    if (key?.startsWith(PREFIX)) keys.push(key)
  }
  keys.forEach((key) => storage.removeItem(key))
}
