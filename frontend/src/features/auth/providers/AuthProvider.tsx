import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { CurrentUser, Permission } from '../../../shared/types/auth'
import { authApi, AuthApiError, toCurrentUser } from '../api/authApi'
import { AuthContext, type AuthContextValue } from '../model/authContext'
import { hasAnyPermission, hasPermission } from '../model/permissions'
import { useQueryClient } from '@tanstack/react-query'
import { accessTokenExpiryMs } from '../lib/tokenExpiry'

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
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

  useEffect(() => {
    const expire = () => { setAccessToken(null); setCurrentUser(null); queryClient.removeQueries() }
    window.addEventListener('classdent:session-expired', expire)
    return () => window.removeEventListener('classdent:session-expired', expire)
  }, [queryClient])

  useEffect(() => {
    if (!accessToken) return
    const expiresAt = accessTokenExpiryMs(accessToken)
    if (!expiresAt) return
    let active = true
    const refreshBeforeExpiry = window.setTimeout(async () => {
      try {
        const session = await authApi.refresh()
        if (!session.accessToken) throw new Error('Missing access token')
        if (active) {
          setAccessToken(session.accessToken)
          setCurrentUser(toCurrentUser(session))
        }
      } catch {
        if (active) window.dispatchEvent(new CustomEvent('classdent:session-expired'))
      }
    }, Math.max(1_000, expiresAt - Date.now() - 60_000))
    return () => { active = false; window.clearTimeout(refreshBeforeExpiry) }
  }, [accessToken])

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
    queryClient.removeQueries()
  }, [accessToken, queryClient])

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
