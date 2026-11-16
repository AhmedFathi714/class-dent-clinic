type ConflictError = {
  code?: unknown
  details?: { affectedCount?: unknown }
}

const conflictCodes = new Set([
  'SCHEDULE_HAS_FUTURE_APPOINTMENTS',
  'DOCTOR_HAS_FUTURE_APPOINTMENTS',
  'EMPLOYEE_FUTURE_APPOINTMENTS',
])

export function doctorAvailabilityConflictMessage(error: unknown): string | null {
  if (!error || typeof error !== 'object') return null
  const candidate = error as ConflictError
  if (typeof candidate.code !== 'string' || !conflictCodes.has(candidate.code)) return null
  const rawCount = candidate.details?.affectedCount
  const count = typeof rawCount === 'number' && Number.isInteger(rawCount) && rawCount > 0 ? rawCount : null
  const countLabel = count === null ? 'مواعيد مستقبلية' : `${count} ${count === 1 ? 'موعد مستقبلي' : 'مواعيد مستقبلية'}`
  return `لا يمكن تنفيذ الإجراء لأن للطبيب ${countLabel} ستتأثر. لم يتم تغيير أو إلغاء أي موعد. راجع مواعيد الطبيب، عالج التعارض من مسار المواعيد المصرح، ثم أعد المحاولة.`
}
