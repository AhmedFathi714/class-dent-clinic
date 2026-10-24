import type { ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { useAuth } from '../hooks/useAuth'
import type { Permission } from '../../../shared/types/auth'

interface RequirePermissionProps {
  permissions: Permission[]
  requireAll?: boolean
  children: ReactNode
}

export function RequirePermission({ permissions, requireAll = false, children }: RequirePermissionProps) {
  const { can, canAny } = useAuth()
  const location = useLocation()

  if (requireAll ? !permissions.every((permission) => can(permission)) : !canAny(permissions)) {
    return <Navigate to="/unauthorized" replace state={{ from: location.pathname }} />
  }

  return children
}
