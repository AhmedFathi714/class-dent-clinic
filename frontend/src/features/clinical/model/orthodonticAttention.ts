type TodayCase = { caseId: string | null; hasActiveCase: boolean }
type CaseRow = { caseId: string; status: string; pendingDiagnosticCount: number; waitingReviewCount: number; nextAppointmentAt: string | null }

export function orthodonticAttentionSummary(input: { today: TodayCase[]; cases: CaseRow[] }) {
  const attendingToday = new Set(input.today.filter((item) => item.hasActiveCase && item.caseId).map((item) => item.caseId)).size
  const active = input.cases.filter((item) => item.status === 'ACTIVE')
  return {
    attendingToday,
    awaitingResult: active.filter((item) => item.pendingDiagnosticCount > 0).length,
    awaitingReview: active.filter((item) => item.waitingReviewCount > 0).length,
    followUpAttention: active.filter((item) => !item.nextAppointmentAt && item.pendingDiagnosticCount === 0 && item.waitingReviewCount === 0).length,
  }
}
