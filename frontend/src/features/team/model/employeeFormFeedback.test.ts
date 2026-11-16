import { describe, expect, it } from 'vitest'
import { TeamApiError } from '../api/teamApi'
import { employeeCreateFeedback } from './employeeFormFeedback'

describe('employee creation feedback', () => {
  it('maps backend validation fields to actionable Arabic field errors', () => {
    expect(employeeCreateFeedback(new TeamApiError(400, 'EMPLOYEE_INVALID_INPUT', 'Invalid username', { field: 'username' }))).toEqual({
      field: 'username',
      message: 'اسم المستخدم يقبل حروف إنجليزية صغيرة وأرقام و . _ - فقط.',
    })
    expect(employeeCreateFeedback(new TeamApiError(409, 'AUTH_USER_EXISTS', 'conflict'))).toEqual({
      field: 'email',
      message: 'البريد الإلكتروني أو اسم المستخدم مستخدم بالفعل. راجع الحساب الموجود بدل إعادة الإضافة.',
    })
  })

  it('explains the committed-account state when invitation delivery fails', () => {
    expect(employeeCreateFeedback(new TeamApiError(503, 'AUTH_INVITATION_DELIVERY_FAILED', 'delivery failed'))).toEqual({
      field: null,
      message: 'تم إنشاء حساب الموظف، لكن الدعوة لم تصل. افتح ملف الموظف وأعد إرسال الدعوة بعد مراجعة إعداد البريد.',
      accountCreated: true,
    })
  })
})
