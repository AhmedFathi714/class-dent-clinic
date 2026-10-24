import { describe, expect, it } from 'vitest'
import { medicalSafetySummary } from './medicalSafetySummary'

const empty = { questionnaire: {}, allergies: null, chronicConditions: null, currentMedications: null, importantMedicalNotes: null }
describe('clinical safety summary', () => {
  it('does not present missing information as a negative answer', () => {
    expect(medicalSafetySummary(empty).every(row => row.answer === 'NOT_RECORDED')).toBe(true)
  })
  it('shows an explicitly recorded negative answer even without free text', () => {
    const result = medicalSafetySummary({ ...empty, questionnaire: { HAS_ALLERGIES: { answer: 'NO', details: null } } })
    expect(result[0]).toMatchObject({ answer: 'NO', text: 'لا' })
    expect(result[1].answer).toBe('NOT_RECORDED')
  })
  it('preserves legacy recorded alerts and explicit positive answers without details', () => {
    const result = medicalSafetySummary({ ...empty, allergies: 'Synthetic allergy', questionnaire: { TAKES_MEDICATIONS: { answer: 'YES', details: null } } })
    expect(result[0]).toMatchObject({ answer: 'YES', text: 'Synthetic allergy' })
    expect(result[2]).toMatchObject({ answer: 'YES', text: 'نعم — التفاصيل غير مسجلة' })
  })
})
