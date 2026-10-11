import type { ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { useAuth } from '../hooks/useAuth'
import type { Permission } from '../../../shared/types/auth'

interface RequirePermissionProps {
  permissions: Permission[]
  children: ReactNode
}

export function RequirePermission({ permissions, children }: RequirePermissionProps) {
  const { canAny } = useAuth()
  const location = useLocation()

  if (!canAny(permissions)) {
    return <Navigate to="/unauthorized" replace state={{ from: location.pathname }} />
  }

  return children
}
