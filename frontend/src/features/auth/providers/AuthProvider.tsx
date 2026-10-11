import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { CurrentUser, Permission } from '../../../shared/types/auth'
import { authApi, AuthApiError, toCurrentUser } from '../api/authApi'
import { AuthContext, type AuthContextValue } from '../model/authContext'
import { hasAnyPermission, hasPermission } from '../model/permissions'

export function AuthProvider({ children }: { children: ReactNode }) {
  const [currentUser, setCurrentUser] = useState<CurrentUser | null>(null)
  const [accessToken, setAccessToken] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(true)

  useEffect(() => {
    let active = true
    async function restoreSession() {
      try {
        const session = await authApi.refresh()
        if (!session.accessToken) throw new Error('Missing access token')
        const context = await authApi.me(session.accessToken)
        if (active) {
          setAccessToken(session.accessToken)
          setCurrentUser(toCurrentUser(context))
        }
      } catch {
        if (active) {
          setAccessToken(null)
          setCurrentUser(null)
        }
      } finally {
        if (active) setIsLoading(false)
      }
    }
    void restoreSession()
    return () => { active = false }
  }, [])

  const login = useCallback(async (identifier: string, password: string) => {
    const session = await authApi.login(identifier, password)
    if (!session.accessToken) throw new Error('Missing access token')
    const user = toCurrentUser(session)
    setAccessToken(session.accessToken)
    setCurrentUser(user)
    return user
  }, [])

  const logout = useCallback(async () => {
    if (!accessToken) throw new AuthApiError(401, 'AUTH_UNAUTHENTICATED', 'Authentication is required')
    await authApi.logout(accessToken)
    setAccessToken(null)
    setCurrentUser(null)
  }, [accessToken])

  const changeOwnPassword = useCallback(async (currentPassword: string, newPassword: string) => {
    if (!accessToken) throw new AuthApiError(401, 'AUTH_UNAUTHENTICATED', 'Authentication is required')
    await authApi.changeOwnPassword(accessToken, currentPassword, newPassword)
    setAccessToken(null)
    setCurrentUser(null)
  }, [accessToken])

  const can = useCallback((permission?: Permission) => hasPermission(currentUser?.permissions ?? [], permission), [currentUser])
  const canAny = useCallback((permissions?: readonly Permission[]) => hasAnyPermission(currentUser?.permissions ?? [], permissions), [currentUser])

  const value = useMemo<AuthContextValue>(() => ({
    currentUser,
    accessToken,
    isLoading,
    login,
    logout,
    changeOwnPassword,
    can,
    canAny,
  }), [accessToken, can, canAny, changeOwnPassword, currentUser, isLoading, login, logout])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
