import type { MedicalSafety } from '../../patients/api/patientApi'

const fields = [
  ['HAS_ALLERGIES', 'حساسية', 'allergies'],
  ['HAS_CHRONIC_CONDITIONS', 'مرض مزمن', 'chronicConditions'],
  ['TAKES_MEDICATIONS', 'أدوية حالية', 'currentMedications'],
  ['HAS_IMPORTANT_MEDICAL_NOTES', 'ملاحظة مهمة', 'importantMedicalNotes'],
] as const

export function medicalSafetySummary(data: Pick<MedicalSafety, 'questionnaire' | 'allergies' | 'chronicConditions' | 'currentMedications' | 'importantMedicalNotes'>) {
  return fields.map(([code, label, field]) => {
    const stored = data.questionnaire[code]
    const answer = stored?.answer ?? (data[field] ? 'YES' : 'NOT_RECORDED')
    return {
      code, label, answer,
      text: answer === 'NO' ? 'لا' : answer === 'YES' ? stored?.details || data[field] || 'نعم — التفاصيل غير مسجلة' : 'غير مسجل — يحتاج مراجعة',
    }
  })
}
