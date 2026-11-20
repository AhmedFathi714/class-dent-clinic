import { useEffect, useRef, type ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { useAuth } from '../hooks/useAuth'
import { workspaceAfterAuthorizationTransition } from '../model/workspaceRouting'

export function AuthorizationTransitionRedirect({ children }: { children: ReactNode }) {
  const { activeWorkspace, authorizationScopeKey, currentUser } = useAuth()
  const location = useLocation()
  const previousScopeKey = useRef(authorizationScopeKey)
  const previous = previousScopeKey.current
  const destination = workspaceAfterAuthorizationTransition(
    previous,
    authorizationScopeKey,
    currentUser?.permissions ?? [],
    activeWorkspace?.path,
  )
  useEffect(() => {
    previousScopeKey.current = authorizationScopeKey
  }, [authorizationScopeKey])

  if (destination) {
    const currentLocation = `${location.pathname}${location.search}`
    if (currentLocation !== destination) return <Navigate to={destination} replace />
  }

  return children
}
