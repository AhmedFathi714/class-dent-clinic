import { useEffect, useState } from 'react'
import { Button } from '../../../shared/components/ui/Button'
import { Dialog } from '../../../shared/components/ui/Dialog'
import { authApi, AuthApiError } from '../../auth/api/authApi'
import { useAuth } from '../../auth/hooks/useAuth'

export function TemporaryCredentialDialog({ account, onClose, onUpdated }: { account: { id: string; email: string | null; username?: string }; onClose: () => void; onUpdated: () => Promise<void> }) {
  const { accessToken } = useAuth()
  const [verified, setVerified] = useState(false)
  const [handoff, setHandoff] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [issued, setIssued] = useState(false)
  const [visible, setVisible] = useState(false)
  const [credential, setCredential] = useState<{ temporaryPassword: string; expiresAt: string } | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    const clear = () => { if (document.visibilityState !== 'visible') setCredential(null) }
    document.addEventListener('visibilitychange', clear)
    return () => document.removeEventListener('visibilitychange', clear)
  }, [])
  async function issue() {
    if (!accessToken || busy || !verified || !handoff || !reason.trim()) return
    setBusy(true); setError('')
    try {
      const result = await authApi.issueTemporaryCredential(accessToken, account.id, { identityVerified: verified, handoffConfirmed: handoff, reason: reason.trim() })
      setIssued(true)
      // Secret lives only in this mounted component; never React Query or persistent storage.
      if (document.visibilityState === 'visible') setCredential(result)
      await onUpdated()
    } catch (e) {
      setError(e instanceof AuthApiError && e.code === 'AUTH_LAST_OWNER_REQUIRED'
        ? 'لا يمكن تقييد آخر Owner قادر على الدخول.'
        : 'تعذر تأكيد الإصدار. راجع حالة الحساب؛ لو لم تستلم الكلمة المؤقتة، أصدر واحدة جديدة بدل محاولة استرجاعها.')
    } finally { setBusy(false) }
  }
  return <Dialog title="تسليم كلمة مرور مؤقتة" description="للموظف المتحقق من هويته فقط. لن يُرسل بريد تلقائيًا، ولا يمكن استرجاع الكلمة بعد إغلاق الشاشة." onClose={onClose} busy={busy} size="md">
    <p className="text-sm break-all" dir="ltr">{account.email || account.username || 'هوية داخلية بدون بريد'}</p>
    {issued ? <div className="mt-5 space-y-4">
      {credential ? <>
        <label className="block text-sm font-bold">كلمة المرور المؤقتة — عرض لمرة واحدة<input readOnly type={visible ? 'text' : 'password'} autoComplete="off" className="field mt-2" dir="ltr" value={credential.temporaryPassword} /></label>
        <Button variant="secondary" onClick={() => setVisible(!visible)}>{visible ? 'إخفاء كلمة المرور المؤقتة' : 'إظهار الكلمة للتسليم'}</Button>
        <p className="text-sm leading-7 text-ink-600">انسخها من الحقل وسلّمها للموظف عبر قناة خاصة. تنتهي في {new Date(credential.expiresAt).toLocaleString('ar-EG')}. الموظف يختار كلمة مروره الخاصة عند أول دخول.</p>
      </> : <p role="status" className="text-sm leading-7">تم إخفاء الكلمة المؤقتة لحماية الحساب. لو لم تُسلَّم، أغلق الشاشة وأعد الإصدار؛ الكلمة القديمة ستُلغى.</p>}
      <Button onClick={() => { setCredential(null); onClose() }}>إنهاء التسليم وإخفاء الكلمة</Button>
    </div> : <div className="mt-5 space-y-4">
      <label className="flex items-start gap-3 text-sm leading-7"><input className="mt-2" type="checkbox" checked={verified} onChange={e => setVerified(e.target.checked)} />تحققت من هوية الموظف قبل تسليم بيانات الدخول</label>
      <label className="flex items-start gap-3 text-sm leading-7"><input className="mt-2" type="checkbox" checked={handoff} onChange={e => setHandoff(e.target.checked)} />سأسلّمها للموظف عبر قناة خاصة، بدون حفظها في ملفات أو تقارير</label>
      <label className="block text-sm font-bold">سبب الإصدار<textarea className="field mt-2" maxLength={300} value={reason} onChange={e => setReason(e.target.value)} /></label>
      <Button disabled={busy || !verified || !handoff || !reason.trim()} onClick={() => void issue()}>{busy ? 'جاري الإصدار…' : 'إصدار وعرض مرة واحدة'}</Button>
    </div>}
    {error && <p role="alert" className="mt-4 text-sm text-danger">{error}</p>}
  </Dialog>
}
