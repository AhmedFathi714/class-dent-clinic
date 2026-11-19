import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { Button } from '../../../shared/components/ui/Button'
import { Card } from '../../../shared/components/ui/Card'
import { AuthApiError } from '../api/authApi'
import { PasswordInput } from '../components/PasswordInput'
import { useAuth } from '../hooks/useAuth'
import { confirmAction } from '../../../shared/lib/confirmAction'
import { useUnsavedChanges } from '../../../shared/hooks/useUnsavedChanges'

export function ChangePasswordPage({ forced = false }: { forced?: boolean }) {
  const { changeOwnPassword, logout } = useAuth()
  const navigate = useNavigate()
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  useUnsavedChanges(Boolean(currentPassword || newPassword || confirmation) && !loading)

  async function submit(event: FormEvent) {
    event.preventDefault()
    setError('')
    if (newPassword !== confirmation) return setError('كلمتا المرور الجديدتان غير متطابقتين.')
    if (!await confirmAction({ title: 'تغيير كلمة المرور؟', description: 'سيتم حفظ كلمة المرور الجديدة وإلغاء الجلسات القديمة. سجّل الدخول بعدها بكلمة مرورك الجديدة.', confirmLabel: 'حفظ كلمة المرور', tone: 'danger' })) return
    setLoading(true)
    try {
      await changeOwnPassword(currentPassword, newPassword)
      navigate('/login', { replace: true })
    } catch (requestError) {
      setError(requestError instanceof AuthApiError && requestError.code === 'AUTH_PASSWORD_BLOCKED'
        ? 'كلمة المرور شائعة أو سهلة التخمين. اختَر عبارة مختلفة عن بيانات حسابك.'
        : requestError instanceof AuthApiError && requestError.status === 401
          ? 'كلمة المرور الحالية غير صحيحة أو انتهت صلاحية الجلسة.'
          : 'تعذر تغيير كلمة المرور. راجع الشروط وحاول مرة أخرى.')
    } finally { setLoading(false) }
  }

  return <main className="page-container max-w-2xl" dir="rtl">
    <h1 className="text-2xl font-bold text-ink-950">{forced ? 'اختَر كلمة مرورك قبل بدء العمل' : 'تغيير كلمة المرور'}</h1>
    <p className="mt-3 text-sm leading-7 text-ink-600">{forced ? 'حسابك يستخدم كلمة مرور مؤقتة. اختَر كلمة مرور خاصة بك لفتح مساحة العمل.' : 'استخدم كلمة مرور قوية ومختلفة عن كلمة المرور الحالية.'}</p>
    <Card className="mt-6 p-6 sm:p-8"><form onSubmit={submit} className="space-y-5">
      <PasswordInput label="كلمة المرور الحالية" value={currentPassword} onChange={setCurrentPassword} autoComplete="current-password" />
      <PasswordInput label="كلمة المرور الجديدة" value={newPassword} onChange={setNewPassword} />
      <PasswordInput label="تأكيد كلمة المرور الجديدة" value={confirmation} onChange={setConfirmation} />
      <p className="text-sm leading-7 text-ink-600">من 15 إلى 128 حرفًا. العربية والمسافات والرموز مسموحة، بدون اشتراط حروف كبيرة أو أرقام. تجنّب العبارات الشائعة وبيانات حسابك.</p>
      {error && <p role="alert" className="rounded-xl bg-danger/[0.07] px-4 py-3 text-sm text-danger">{error}</p>}
      <div className="flex flex-wrap gap-3"><Button type="submit" disabled={loading}>{loading ? 'جاري الحفظ…' : 'تغيير كلمة المرور'}</Button>
        {forced && <Button type="button" variant="secondary" disabled={loading} onClick={() => { void logout().then(() => navigate('/login', { replace: true })).catch(() => setError('تعذر تسجيل الخروج. حاول مرة أخرى.')) }}>تسجيل الخروج</Button>}
      </div>
    </form></Card>
  </main>
}
