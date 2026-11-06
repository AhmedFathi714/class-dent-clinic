import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { Button } from '../../../shared/components/ui/Button'
import { Card } from '../../../shared/components/ui/Card'
import { AuthApiError } from '../api/authApi'
import { PasswordInput } from '../components/PasswordInput'
import { useAuth } from '../hooks/useAuth'
import { confirmAction } from '../../../shared/lib/confirmAction'
import { useUnsavedChanges } from '../../../shared/hooks/useUnsavedChanges'

export function ChangePasswordPage() {
  const { changeOwnPassword } = useAuth()
  const navigate = useNavigate()
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const dirty = Boolean(currentPassword || newPassword || confirmation)
  useUnsavedChanges(dirty && !loading)

  async function submit(event: FormEvent) {
    event.preventDefault()
    setError('')
    if (newPassword !== confirmation) return setError('كلمتا المرور الجديدتان غير متطابقتين.')
    const confirmed = await confirmAction({
      title: 'تغيير كلمة المرور؟',
      description: 'سيتم حفظ كلمة المرور الجديدة وستحتاج إلى تسجيل الدخول مرة أخرى.',
      confirmLabel: 'حفظ كلمة المرور',
      tone: 'danger',
    })
    if (!confirmed) return
    setLoading(true)
    try {
      await changeOwnPassword(currentPassword, newPassword)
      navigate('/login', { replace: true })
    } catch (requestError) {
      setError(requestError instanceof AuthApiError && requestError.status === 401 ? 'كلمة المرور الحالية غير صحيحة.' : 'تعذر تغيير كلمة المرور. راجع شروط كلمة المرور.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="page-container max-w-2xl">
      <p className="text-sm font-semibold text-gold-500">حسابي · الأمان</p>
      <h1 className="mt-1 text-2xl font-bold text-ink-950">تغيير كلمة المرور</h1>
      <p className="mt-2 text-sm text-ink-500">استخدم كلمة مرور قوية ومختلفة عن كلمة المرور الحالية.</p>
      <Card className="mt-6 p-6 sm:p-8">
        <form onSubmit={submit} className="space-y-5">
          <PasswordInput label="كلمة المرور الحالية" value={currentPassword} onChange={setCurrentPassword} autoComplete="current-password" />
          <PasswordInput label="كلمة المرور الجديدة" value={newPassword} onChange={setNewPassword} />
          <PasswordInput label="تأكيد كلمة المرور الجديدة" value={confirmation} onChange={setConfirmation} />
          <p className="text-xs leading-6 text-ink-500">10 أحرف على الأقل، تشمل حرفًا كبيرًا وصغيرًا ورقمًا، ومختلفة عن كلمة المرور الحالية.</p>
          {error && <p role="alert" className="rounded-xl bg-danger/[0.07] px-4 py-3 text-sm text-danger">{error}</p>}
          <Button type="submit" disabled={loading}>{loading ? 'جاري الحفظ…' : 'تغيير كلمة المرور'}</Button>
        </form>
      </Card>
    </div>
  )
}
