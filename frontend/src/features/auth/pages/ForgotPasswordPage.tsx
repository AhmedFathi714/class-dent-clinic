import { ArrowRight, Mail } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { Button } from '../../../shared/components/ui/Button'
import { authApi } from '../api/authApi'
import { AuthFlowLayout } from '../components/AuthFlowLayout'

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [loading, setLoading] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    setLoading(true)
    try {
      await authApi.requestForgotPassword(email.trim())
      setSubmitted(true)
    } finally {
      setLoading(false)
    }
  }

  return (
    <AuthFlowLayout title="نسيت كلمة المرور؟" description="اكتب بريد حسابك الداخلي. لو الحساب موجود، هنرسل تعليمات إعادة التعيين.">
      {submitted ? (
        <div className="rounded-2xl border border-success/20 bg-success/[0.07] p-5 text-sm leading-7 text-success">
          راجع بريدك الإلكتروني. نفس الرسالة تظهر دائمًا لحماية بيانات حسابات الفريق.
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-5">
          <label className="block">
            <span className="mb-2 block text-sm font-semibold text-ink-700">البريد الإلكتروني</span>
            <span className="relative block">
              <Mail className="absolute right-4 top-1/2 size-[18px] -translate-y-1/2 text-ink-500" />
              <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} required autoComplete="email" className="focus-ring h-12 w-full rounded-xl border border-black/[0.09] bg-white pr-11 pl-4 text-sm outline-none" />
            </span>
          </label>
          <Button type="submit" className="w-full" disabled={loading}>{loading ? 'جاري الإرسال…' : 'إرسال التعليمات'}</Button>
        </form>
      )}
      <Link to="/login" className="mt-6 flex items-center justify-center gap-2 text-sm font-semibold text-ink-700"><ArrowRight className="size-4" />العودة لتسجيل الدخول</Link>
    </AuthFlowLayout>
  )
}
