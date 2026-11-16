import { TeamApiError } from '../api/teamApi'

type EmployeeField = 'fullName' | 'phone' | 'email' | 'username' | 'workBranchIds' | 'accessBranchIds' | 'roleIds'
export type EmployeeCreateFeedback = { field: EmployeeField | null; message: string; accountCreated?: boolean }

export function employeeCreateFeedback(error: unknown): EmployeeCreateFeedback {
  if (!(error instanceof TeamApiError)) return { field: null, message: 'تعذر إضافة الموظف. حاول مرة أخرى أو راجع إعدادات النظام.' }
  if (error.code === 'AUTH_INVITATION_DELIVERY_FAILED') return {
    field: null,
    message: 'تم إنشاء حساب الموظف، لكن الدعوة لم تصل. افتح ملف الموظف وأعد إرسال الدعوة بعد مراجعة إعداد البريد.',
    accountCreated: true,
  }
  if (error.code === 'AUTH_USER_EXISTS') return { field: 'email', message: 'البريد الإلكتروني أو اسم المستخدم مستخدم بالفعل. راجع الحساب الموجود بدل إعادة الإضافة.' }
  const field = typeof error.details === 'object' && error.details && 'field' in error.details ? String((error.details as { field?: unknown }).field) : ''
  if (field === 'username') return { field: 'username', message: 'اسم المستخدم يقبل حروف إنجليزية صغيرة وأرقام و . _ - فقط.' }
  if (field === 'email') return { field: 'email', message: 'أدخل بريدًا إلكترونيًا صحيحًا وغير مستخدم.' }
  if (field === 'workBranchIds' || field === 'accessBranchIds') return { field, message: 'اختر فرعًا مصرحًا من فروع العيادة.' }
  if (field === 'roleIds') return { field, message: 'اختر دورًا واحدًا على الأقل.' }
  return { field: null, message: 'تعذر إضافة الموظف. راجع البيانات المطلوبة وحاول مرة أخرى.' }
}
