import { Eye, EyeOff, LockKeyhole, LogIn, UserRound } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom'
import { BrandMark } from '../../../shared/components/BrandMark'
import { EnvironmentBanner } from '../../../shared/components/EnvironmentBanner'
import { Button } from '../../../shared/components/ui/Button'
import { AuthApiError } from '../api/authApi'
import { useAuth } from '../hooks/useAuth'
import { availableWorkspaces, resolveActiveWorkspace } from '../model/workspaceRouting'

export function LoginPage() {
  const { currentUser, isLoading, login } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [identifier, setIdentifier] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState('')

  if (!isLoading && currentUser) return <Navigate to="/" replace />

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setIsSubmitting(true)
    try {
      const user = await login(identifier.trim(), password)
      const requestedPath = (location.state as { from?: string } | null)?.from
      const workspaces = availableWorkspaces(user.roles, user.permissions)
      const destination = user.mustChangePassword ? '/account/change-password' : workspaces.length > 1
        ? '/select-workspace'
        : requestedPath && requestedPath !== '/login'
        ? requestedPath
        : resolveActiveWorkspace(user.roles, user.permissions, null)?.path ?? '/unauthorized'
      navigate(destination, { replace: true })
    } catch (loginError) {
      if (loginError instanceof AuthApiError && loginError.code === 'AUTH_ACCOUNT_LOCKED') setError('الحساب مقفول. تواصل مع مدير النظام لإعادة تنشيطه.')
      else if (loginError instanceof AuthApiError && loginError.code === 'AUTH_TEMPORARY_PASSWORD_EXPIRED') setError('انتهت صلاحية كلمة المرور المؤقتة. اطلب من Owner إصدار كلمة مرور مؤقتة جديدة.')
      else if (loginError instanceof AuthApiError && loginError.code === 'AUTH_ACCOUNT_DISABLED') setError('الحساب معطّل. تواصل مع مدير النظام.')
      else setError(loginError instanceof AuthApiError && loginError.status === 401
        ? 'بيانات الدخول غير صحيحة. راجع اسم المستخدم وكلمة المرور.'
        : 'تعذر تسجيل الدخول الآن. حاول مرة أخرى.')
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <main className="relative min-h-screen overflow-hidden bg-cream-100" dir="rtl">
      <EnvironmentBanner />
      <div className="grid min-h-[calc(100vh-32px)] lg:grid-cols-[0.9fr_1.1fr]">
      <section className="relative hidden overflow-hidden bg-ink-950 p-12 text-white lg:flex lg:flex-col lg:justify-between">
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_20%_15%,rgba(201,164,92,0.18),transparent_30rem)]" />
        <div className="absolute -bottom-40 -left-28 size-[34rem] rounded-full border border-white/[0.05]" />
        <div className="absolute -bottom-28 -left-16 size-[25rem] rounded-full border border-gold-400/10" />
        <div className="relative"><BrandMark /></div>
        <div className="relative max-w-xl">
          <p className="mb-5 text-xs font-semibold tracking-[0.18em] text-gold-400">CLASS DENT WORKSPACE</p>
          <h1 className="text-4xl font-bold leading-[1.45]">كل تفاصيل يوم العيادة<br />في مساحة عمل واحدة.</h1>
          <p className="mt-5 max-w-md text-sm leading-8 text-white/50">دخول آمن لفريق Class Dent للوصول إلى المهام اليومية حسب الدور والصلاحيات الممنوحة.</p>
        </div>
        <p className="relative text-xs text-white/25">Class Dent Clinic Management System</p>
      </section>

      <section className="flex min-h-screen items-center justify-center px-5 py-10 sm:px-10">
        <div className="w-full max-w-[440px]">
          <div className="mb-10 lg:hidden"><BrandMark light={false} /></div>
          <div className="mb-8">
            <div className="mb-5 grid size-12 place-items-center rounded-2xl bg-ink-950 text-gold-400 shadow-soft">
              <LockKeyhole className="size-5" strokeWidth={1.8} />
            </div>
            <h2 className="text-3xl font-bold tracking-tight text-ink-950">تسجيل الدخول</h2>
            <p className="mt-2 text-sm leading-7 text-ink-500">أدخل بيانات حسابك للوصول إلى مساحة العمل.</p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-5">
            <label className="block">
              <span className="mb-2 block text-sm font-semibold text-ink-700">اسم المستخدم أو البريد الإلكتروني</span>
              <span className="relative block">
                <UserRound className="pointer-events-none absolute right-4 top-1/2 size-[18px] -translate-y-1/2 text-ink-500" />
                <input
                  value={identifier}
                  onChange={(event) => setIdentifier(event.target.value)}
                  autoComplete="username"
                  required
                  className="focus-ring h-12 w-full rounded-xl border border-black/[0.09] bg-cream-50 pr-11 pl-4 text-sm text-ink-950 outline-none placeholder:text-ink-500/60"
                  placeholder="reception أو البريد الإلكتروني"
                />
              </span>
            </label>

            <label className="block">
              <span className="mb-2 block text-sm font-semibold text-ink-700">كلمة المرور</span>
              <span className="relative block">
                <LockKeyhole className="pointer-events-none absolute right-4 top-1/2 size-[18px] -translate-y-1/2 text-ink-500" />
                <input
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  className="focus-ring h-12 w-full rounded-xl border border-black/[0.09] bg-cream-50 pr-11 pl-12 text-sm text-ink-950 outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((visible) => !visible)}
                  aria-label={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                  className="focus-ring absolute left-3 top-1/2 grid size-8 -translate-y-1/2 place-items-center rounded-lg text-ink-500 hover:bg-black/5"
                >
                  {showPassword ? <EyeOff className="size-[18px]" /> : <Eye className="size-[18px]" />}
                </button>
              </span>
            </label>

            <div className="text-left"><Link to="/forgot-password" className="text-xs font-semibold text-gold-500 hover:text-gold-400">نسيت كلمة المرور؟</Link></div>

            {error && <p role="alert" className="rounded-xl border border-danger/15 bg-danger/[0.07] px-4 py-3 text-sm leading-6 text-danger">{error}</p>}

            <Button type="submit" size="lg" className="w-full" disabled={isSubmitting || !identifier.trim() || !password} icon={<LogIn className="size-[18px]" />}>
              {isSubmitting ? 'جاري تسجيل الدخول…' : 'دخول إلى مساحة العمل'}
            </Button>
          </form>

          <p className="mt-8 text-center text-xs leading-6 text-ink-500">بيانات الدخول مخصصة لفريق العيادة فقط.</p>
        </div>
      </section>
      </div>
    </main>
  )
}
