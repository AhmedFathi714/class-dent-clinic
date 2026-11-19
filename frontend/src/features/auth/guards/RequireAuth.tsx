import type { ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { BrandMark } from '../../../shared/components/BrandMark'
import { useAuth } from '../hooks/useAuth'
import { ChangePasswordPage } from '../pages/ChangePasswordPage'

export function RequireAuth({ children }: { children: ReactNode }) {
  const { currentUser, isLoading, authorizationFreshness, retryAuthorization } = useAuth()
  const location = useLocation()

  if (isLoading) {
    return (
      <div className="grid min-h-screen place-items-center bg-cream-100">
        <div className="flex flex-col items-center gap-5">
          <BrandMark light={false} />
          <span className="size-7 animate-spin rounded-full border-2 border-gold-400 border-t-transparent" aria-label="جاري التحقق من الجلسة" />
        </div>
      </div>
    )
  }

  if (!currentUser) return <Navigate to="/login" replace state={{ from: location.pathname }} />
  if (currentUser.mustChangePassword) return <ChangePasswordPage forced />
  const checking = authorizationFreshness === 'FOREGROUND_BLOCKED'
  const unavailable = authorizationFreshness === 'TEMPORARILY_UNAVAILABLE' || authorizationFreshness === 'STALE_BLOCKED'
  const privateContentBlocked = checking || unavailable

  return (
    <>
      <div
        className={privateContentBlocked ? 'invisible pointer-events-none select-none' : 'contents'}
        aria-hidden={privateContentBlocked || undefined}
        ref={(element) => {
          if (!element) return
          if (privateContentBlocked) element.setAttribute('inert', '')
          else element.removeAttribute('inert')
        }}
        data-authorization-private-content="true"
      >
        {children}
      </div>
      {privateContentBlocked && (
        <div className="fixed inset-0 z-[100] grid min-h-screen place-items-center bg-cream-100 px-5" role="status" aria-live="polite">
          {checking ? (
            <div className="flex flex-col items-center gap-5 text-center">
              <BrandMark light={false} />
              <span className="size-7 animate-spin rounded-full border-2 border-gold-400 border-t-transparent" aria-label="جاري التحقق من صلاحية الوصول" />
              <p className="text-sm font-semibold text-charcoal-600">جاري التحقق من صلاحية الوصول…</p>
            </div>
          ) : (
            <div className="w-full max-w-md rounded-2xl bg-warm-white p-8 text-center shadow-sm">
              <BrandMark light={false} />
              <h1 className="mt-6 text-xl font-bold text-charcoal-950">تعذر التحقق من صلاحية الجلسة</h1>
              <p className="mt-3 text-sm leading-7 text-charcoal-600">تم إخفاء بيانات المرضى مؤقتًا وحفظ المسودة داخل الشاشة فقط. تأكد من الاتصال ثم أعد التحقق.</p>
              <button type="button" className="mt-6 rounded-xl bg-charcoal-950 px-5 py-3 text-sm font-bold text-white" onClick={retryAuthorization}>
                إعادة المحاولة
              </button>
            </div>
          )}
        </div>
      )}
    </>
  )
}
