import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  financialRecoveryApi,
  type FinancialRecoveryEnvelope,
  type FinancialRecoveryResourceType,
} from '../../../shared/api/financialRecoveryApi'
import {
  financialRecoveryEnvelopeIds,
  rememberFinancialRecoveryEnvelope,
  removeFinancialRecoveryEnvelope,
} from '../../../shared/model/financialRecoveryLocator'

interface RecoveryIntentInput {
  accessToken: string | null
  authorizationScopeKey: string
  resourceType: FinancialRecoveryResourceType
  resourceId: string
  branchId: string
  operationType: string
}

export function useFinancialRecoveryIntent(input: RecoveryIntentInput) {
  const client = useQueryClient()
  const liveScope = useRef(input.authorizationScopeKey)
  const intentId = useRef<string>(crypto.randomUUID())
  const [localEnvelope, setLocalEnvelope] = useState<FinancialRecoveryEnvelope | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Error | null>(null)
  useEffect(() => {
    const changed = liveScope.current !== input.authorizationScopeKey
    liveScope.current = input.authorizationScopeKey
    if (changed) {
      setLocalEnvelope(null)
      intentId.current = crypto.randomUUID()
    }
  }, [input.authorizationScopeKey])
  const recoveries = useQuery({
    queryKey: ['financial-recovery-envelopes', input.authorizationScopeKey],
    queryFn: () => financialRecoveryApi.restore(input.accessToken!, financialRecoveryEnvelopeIds(window.sessionStorage)),
    enabled: Boolean(input.accessToken),
  })
  const restoredEnvelope = useMemo(() => recoveries.data?.find((envelope) =>
    envelope.resourceType === input.resourceType
      && envelope.resourceId === input.resourceId
      && envelope.branchId === input.branchId
      && envelope.operationType === input.operationType,
  ) ?? null, [input.branchId, input.operationType, input.resourceId, input.resourceType, recoveries.data])
  const pendingEnvelope = localEnvelope ?? restoredEnvelope
  const ready = !recoveries.isPending && !recoveries.isError

  useEffect(() => {
    if (!restoredEnvelope) return
    intentId.current = restoredEnvelope.id
    setLocalEnvelope(restoredEnvelope)
  }, [restoredEnvelope])

  async function refresh() {
    await client.invalidateQueries({ queryKey: ['financial-recovery-envelopes'] })
  }

  async function executeCommand(command: Record<string, unknown>) {
    if (!input.accessToken) throw new Error('Authentication is required')
    if (!ready) throw new Error('تعذر التأكد من المحاولات المالية السابقة. استعد الاتصال وحاول التحقق قبل تسجيل عملية جديدة.')
    if (pendingEnvelope) throw new Error('لازم تتحقق من العملية السابقة قبل تسجيل عملية جديدة.')
    setBusy(true); setError(null)
    const requestScope = input.authorizationScopeKey
    const recoveryId = intentId.current
    rememberFinancialRecoveryEnvelope(window.sessionStorage, recoveryId)
    try {
      const envelope = await financialRecoveryApi.create(input.accessToken, {
        recoveryId,
        resourceType: input.resourceType,
        resourceId: input.resourceId,
        operationType: input.operationType,
        command: { ...command, idempotencyKey: recoveryId },
      })
      if (liveScope.current !== requestScope) throw new Error('Authorization changed during the financial operation')
      if (envelope.id !== recoveryId) {
        removeFinancialRecoveryEnvelope(window.sessionStorage, recoveryId)
        rememberFinancialRecoveryEnvelope(window.sessionStorage, envelope.id)
        intentId.current = envelope.id
      }
      setLocalEnvelope(envelope)
      const executed = await financialRecoveryApi.execute(input.accessToken, envelope.id)
      if (liveScope.current !== requestScope) throw new Error('Authorization changed during the financial operation')
      const verified = await financialRecoveryApi.verify(input.accessToken, envelope.id)
      if (liveScope.current !== requestScope) throw new Error('Authorization changed during the financial operation')
      setLocalEnvelope(verified.envelope)
      return { executed, verified }
    } catch (cause) {
      const next = cause instanceof Error ? cause : new Error('تعذر تأكيد نتيجة العملية المالية.')
      setError(next)
      await refresh().catch(() => undefined)
      throw next
    } finally { setBusy(false) }
  }

  async function verifyPending() {
    if (!input.accessToken || !pendingEnvelope) throw new Error('لا توجد عملية معلقة.')
    setBusy(true); setError(null)
    const requestScope = input.authorizationScopeKey
    try {
      const verified = await financialRecoveryApi.verify(input.accessToken, pendingEnvelope.id)
      if (liveScope.current !== requestScope) throw new Error('Authorization changed during the financial operation')
      setLocalEnvelope(verified.envelope)
      return verified
    } catch (cause) {
      const next = cause instanceof Error ? cause : new Error('تعذر التحقق من العملية المالية.')
      setError(next); throw next
    } finally { setBusy(false) }
  }

  async function retryPending() {
    if (!input.accessToken || !pendingEnvelope) throw new Error('لا توجد عملية معلقة.')
    setBusy(true); setError(null)
    const requestScope = input.authorizationScopeKey
    try {
      await financialRecoveryApi.execute(input.accessToken, pendingEnvelope.id)
      if (liveScope.current !== requestScope) throw new Error('Authorization changed during the financial operation')
      const verified = await financialRecoveryApi.verify(input.accessToken, pendingEnvelope.id)
      if (liveScope.current !== requestScope) throw new Error('Authorization changed during the financial operation')
      setLocalEnvelope(verified.envelope)
      return verified
    } catch (cause) {
      const next = cause instanceof Error ? cause : new Error('تعذر إعادة إرسال نفس العملية.')
      setError(next); throw next
    } finally { setBusy(false) }
  }

  async function clearPending() {
    const id = pendingEnvelope?.id ?? intentId.current
    removeFinancialRecoveryEnvelope(window.sessionStorage, id)
    setLocalEnvelope(null)
    intentId.current = crypto.randomUUID()
    await refresh()
  }

  return { pendingEnvelope, recoveries, ready, busy, error, executeCommand, verifyPending, retryPending, clearPending }
}
