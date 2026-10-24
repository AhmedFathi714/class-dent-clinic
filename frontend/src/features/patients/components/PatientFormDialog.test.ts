import { describe, expect, it } from 'vitest'
import { EMPTY_PATIENT_FORM, validatePatientForm } from '../model/patientForm'

describe('Patient form validation', () => {
  it('returns Arabic required-field messages', () => {
    expect(validatePatientForm(EMPTY_PATIENT_FORM)).toMatchObject({
      fullName: 'الاسم الكامل مطلوب.',
      phone: 'رقم الهاتف مطلوب.',
    })
  })

  it('rejects invalid email and future birth date', () => {
    expect(validatePatientForm({
      ...EMPTY_PATIENT_FORM,
      fullName: 'أحمد محمد',
      phone: '01012345678',
      email: 'invalid',
      dateOfBirth: '2999-01-01',
    })).toMatchObject({
      email: 'أدخل بريدًا إلكترونيًا صحيحًا.',
      dateOfBirth: 'تاريخ الميلاد لا يمكن أن يكون في المستقبل.',
    })
  })
})
