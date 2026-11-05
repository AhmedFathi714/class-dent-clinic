export type V1ReportTab = 'summary'|'operations'|'clinical'|'orthodontics'|'finance'|'call-center'|'patients'

export const V1_REPORT_TABS: Array<[V1ReportTab, string]> = [
  ['summary', 'الملخص التنفيذي'],
  ['operations', 'تشغيل العيادة'],
  ['clinical', 'الأطباء والخدمات'],
  ['orthodontics', 'التقويم والمتابعات'],
  ['finance', 'المالية والأقساط'],
  ['call-center', 'الكول سنتر'],
  ['patients', 'المرضى'],
]
