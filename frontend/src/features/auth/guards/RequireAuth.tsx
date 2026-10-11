import type { ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { BrandMark } from '../../../shared/components/BrandMark'
import { useAuth } from '../hooks/useAuth'

export function RequireAuth({ children }: { children: ReactNode }) {
  const { currentUser, isLoading } = useAuth()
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
  return children
}
