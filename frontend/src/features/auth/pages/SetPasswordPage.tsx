import { CheckCircle2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Button } from '../../../shared/components/ui/Button'
import { authApi, AuthApiError } from '../api/authApi'
import { AuthFlowLayout } from '../components/AuthFlowLayout'
import { PasswordInput } from '../components/PasswordInput'

export function SetPasswordPage({ mode }: { mode: 'invitation' | 'reset' }) {
  const [params] = useSearchParams()
  const token = params.get('token') ?? ''
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)
  const [loading, setLoading] = useState(false)
  const invitation = mode === 'invitation'

  async function submit(event: FormEvent) {
    event.preventDefault()
    setError('')
    if (!token) return setError('الرابط غير مكتمل أو غير صالح.')
    if (password !== confirmation) return setError('كلمتا المرور غير متطابقتين.')
    setLoading(true)
    try {
      if (invitation) await authApi.acceptInvitation(token, password)
      else await authApi.completePasswordReset(token, password)
      setDone(true)
    } catch (requestError) {
      setError(requestError instanceof AuthApiError && ['AUTH_PASSWORD_WEAK', 'AUTH_PASSWORD_BLOCKED'].includes(requestError.code)
        ? 'استخدم عبارة غير شائعة من 15 إلى 128 حرفًا، ومختلفة عن بيانات الحساب.'
        : 'الرابط غير صالح أو انتهت صلاحيته.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <AuthFlowLayout
      title={invitation ? 'تفعيل حسابك' : 'إعادة تعيين كلمة المرور'}
      description={invitation ? 'اختَر كلمة مرورك بنفسك لإكمال تفعيل حساب Class Dent.' : 'اختَر كلمة مرور جديدة وآمنة. سيتم تسجيل خروج كل الجلسات القديمة.'}
    >
      {done ? (
        <div className="text-center">
          <CheckCircle2 className="mx-auto size-12 text-success" />
          <p className="mt-4 text-sm leading-7 text-ink-700">{invitation ? 'تم تفعيل حسابك بنجاح.' : 'تم تغيير كلمة المرور وإلغاء الجلسات القديمة.'}</p>
          <Link to="/login"><Button className="mt-6 w-full">تسجيل الدخول</Button></Link>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-5">
          <PasswordInput label="كلمة المرور الجديدة" value={password} onChange={setPassword} />
          <PasswordInput label="تأكيد كلمة المرور" value={confirmation} onChange={setConfirmation} />
          <p className="text-xs leading-6 text-ink-500">من 15 إلى 128 حرفًا. المسافات والعربية والرموز مسموحة؛ تجنّب العبارات الشائعة وبيانات الحساب.</p>
          {error && <p role="alert" className="rounded-xl bg-danger/[0.07] px-4 py-3 text-sm text-danger">{error}</p>}
          <Button type="submit" className="w-full" disabled={loading}>{loading ? 'جاري الحفظ…' : invitation ? 'تفعيل الحساب' : 'حفظ كلمة المرور'}</Button>
        </form>
      )}
    </AuthFlowLayout>
  )
}
