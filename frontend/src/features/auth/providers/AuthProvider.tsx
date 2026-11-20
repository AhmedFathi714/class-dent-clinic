import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { CurrentUser, Permission } from '../../../shared/types/auth'
import { authApi, AuthApiError, toCurrentUser } from '../api/authApi'
import { AuthContext, type AuthContextValue } from '../model/authContext'
import { hasAnyPermission, hasPermission } from '../model/permissions'
import { useQueryClient } from '@tanstack/react-query'
import { accessTokenExpiryMs } from '../lib/tokenExpiry'
import {
  authorizationFreshness as reduceAuthorizationFreshness,
  AUTHORIZATION_MAX_AGE_MS,
  type AuthorizationFreshness,
  type AuthorizationFreshnessEvent,
} from '../model/authorizationFreshness'
import { clearFinancialRecoveryLocators } from '../../../shared/model/financialRecoveryLocator'
import { availableWorkspaces, resolveActiveWorkspace, workspaceSessionKey, type WorkspaceDefinition } from '../model/workspaceRouting'

const AUTHORIZATION_REVALIDATION_INTERVAL_MS = 2_000

function authorizationScope(user: CurrentUser | null) {
  if (!user) return 'anonymous'
  return [
    user.id,
    user.clinic.id,
    String(user.mustChangePassword === true),
    user.temporaryPasswordExpiresAt ?? '',
    [...user.branches].map((branch) => branch.id).sort().join(','),
    [...user.roles].sort().join(','),
    [...user.permissions].sort().join(','),
  ].join('|')
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const [currentUser, setCurrentUser] = useState<CurrentUser | null>(null)
  const [accessToken, setAccessToken] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [freshness, setFreshness] = useState<AuthorizationFreshness>({ status: 'STALE_BLOCKED', lastVerifiedAt: null })
  const [retrySequence, setRetrySequence] = useState(0)
  const [activeWorkspace, setActiveWorkspace] = useState<WorkspaceDefinition | null>(null)
  const activeScope = useRef<string | null>(null)
  const activeUserId = useRef<string | null>(null)
  const accessTokenRef = useRef<string | null>(null)
  const freshnessRef = useRef(freshness)

  const moveFreshness = useCallback((event: AuthorizationFreshnessEvent) => {
    const previous = freshnessRef.current
    const next = reduceAuthorizationFreshness(previous, event)
    freshnessRef.current = next
    setFreshness(next)
    if (next.status === 'STALE_BLOCKED' && previous.status !== 'STALE_BLOCKED') {
      void queryClient.cancelQueries()
    }
  }, [queryClient])

  const applySession = useCallback(async (token: string, user: CurrentUser, forceBoundary = false) => {
    const nextScope = authorizationScope(user)
    const scopeChanged = activeScope.current !== null && activeScope.current !== nextScope
    if (forceBoundary || scopeChanged) {
      await queryClient.cancelQueries()
      queryClient.removeQueries()
      clearFinancialRecoveryLocators(window.sessionStorage)
    }
    if (forceBoundary) window.sessionStorage.removeItem(workspaceSessionKey(user.id))
    const workspace = resolveActiveWorkspace(user.roles, user.permissions, window.sessionStorage.getItem(workspaceSessionKey(user.id)))
    if (workspace) window.sessionStorage.setItem(workspaceSessionKey(user.id), workspace.id)
    else window.sessionStorage.removeItem(workspaceSessionKey(user.id))
    activeUserId.current = user.id
    setActiveWorkspace(workspace)
    const shouldReplaceUser = forceBoundary || activeScope.current === null || scopeChanged
    activeScope.current = nextScope
    accessTokenRef.current = token
    setAccessToken(token)
    if (shouldReplaceUser) setCurrentUser(user)
  }, [queryClient])

  const clearSession = useCallback(async () => {
    await queryClient.cancelQueries()
    queryClient.removeQueries()
    clearFinancialRecoveryLocators(window.sessionStorage)
    if (activeUserId.current) window.sessionStorage.removeItem(workspaceSessionKey(activeUserId.current))
    activeUserId.current = null
    setActiveWorkspace(null)
    activeScope.current = null
    accessTokenRef.current = null
    setAccessToken(null)
    setCurrentUser(null)
    freshnessRef.current = { status: 'REVOKED', lastVerifiedAt: freshnessRef.current.lastVerifiedAt }
    setFreshness(freshnessRef.current)
  }, [queryClient])

  useEffect(() => {
    let active = true
    async function restoreSession() {
      try {
        const session = await authApi.refresh()
        if (!session.accessToken) throw new Error('Missing access token')
        const context = await authApi.me(session.accessToken)
        if (active) {
          await applySession(session.accessToken, toCurrentUser(context))
          moveFreshness({ type: 'VERIFIED', at: Date.now() })
        }
      } catch {
        if (active) await clearSession()
      } finally {
        if (active) setIsLoading(false)
      }
    }
    void restoreSession()
    return () => { active = false }
  }, [applySession, clearSession, moveFreshness])

  useEffect(() => {
    const expire = () => { void clearSession() }
    window.addEventListener('classdent:session-expired', expire)
    return () => window.removeEventListener('classdent:session-expired', expire)
  }, [clearSession])

  useEffect(() => {
    if (!accessToken) return
    let disposed = false
    let requestSequence = 0
    let activeRequest: AbortController | null = null

    const revalidateAuthorization = async (foreground = false) => {
      if (disposed || (activeRequest && !foreground)) return
      if (foreground) activeRequest?.abort()
      const requestId = ++requestSequence
      const controller = new AbortController()
      activeRequest = controller
      try {
        moveFreshness({ type: foreground ? 'BEGIN_FOREGROUND_REVALIDATION' : 'BEGIN_REVALIDATION', at: Date.now() })
        const context = await authApi.status(accessToken, controller.signal)
        if (!disposed && requestId === requestSequence && accessTokenRef.current === accessToken) {
          const user = toCurrentUser(context)
          if (activeScope.current !== authorizationScope(user)) {
            moveFreshness({ type: 'BEGIN_FOREGROUND_REVALIDATION', at: Date.now() })
          }
          await applySession(accessToken, user)
          if (disposed || requestId !== requestSequence || accessTokenRef.current !== accessToken) return
          moveFreshness({ type: 'VERIFIED', at: Date.now() })
        }
      } catch (error) {
        if (controller.signal.aborted) return
        if (!disposed && requestId === requestSequence && accessTokenRef.current === accessToken) {
          if (error instanceof AuthApiError && (error.status === 401 || error.status === 403)) {
            moveFreshness({ type: 'REVOKED', at: Date.now() })
            await clearSession()
          } else {
            moveFreshness({ type: 'TRANSIENT_FAILURE', at: Date.now() })
          }
        }
      } finally {
        if (activeRequest === controller) activeRequest = null
      }
    }

    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') void revalidateAuthorization()
    }, AUTHORIZATION_REVALIDATION_INTERVAL_MS)
    const revalidateOnFocus = () => {
      void revalidateAuthorization(true)
    }
    const revalidateWhenVisible = () => {
      if (document.visibilityState === 'visible') {
        void revalidateAuthorization(true)
      }
    }
    window.addEventListener('focus', revalidateOnFocus)
    document.addEventListener('visibilitychange', revalidateWhenVisible)
    if (retrySequence > 0) void revalidateAuthorization(true)

    return () => {
      disposed = true
      requestSequence += 1
      activeRequest?.abort()
      window.clearInterval(interval)
      window.removeEventListener('focus', revalidateOnFocus)
      document.removeEventListener('visibilitychange', revalidateWhenVisible)
    }
  }, [accessToken, applySession, clearSession, moveFreshness, retrySequence])

  useEffect(() => {
    if (!accessToken || freshness.lastVerifiedAt === null) return
    const remaining = Math.max(0, freshness.lastVerifiedAt + AUTHORIZATION_MAX_AGE_MS - Date.now())
    const timer = window.setTimeout(() => moveFreshness({ type: 'CLOCK', at: Date.now() }), remaining)
    return () => window.clearTimeout(timer)
  }, [accessToken, freshness.lastVerifiedAt, moveFreshness])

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
          await applySession(session.accessToken, toCurrentUser(session))
        }
      } catch {
        if (active) window.dispatchEvent(new CustomEvent('classdent:session-expired'))
      }
    }, Math.max(1_000, expiresAt - Date.now() - 60_000))
    return () => { active = false; window.clearTimeout(refreshBeforeExpiry) }
  }, [accessToken, applySession])

  const login = useCallback(async (identifier: string, password: string) => {
    const session = await authApi.login(identifier, password)
    if (!session.accessToken) throw new Error('Missing access token')
    const user = toCurrentUser(session)
    await applySession(session.accessToken, user, true)
    moveFreshness({ type: 'VERIFIED', at: Date.now() })
    return user
  }, [applySession, moveFreshness])

  const logout = useCallback(async () => {
    if (!accessToken) throw new AuthApiError(401, 'AUTH_UNAUTHENTICATED', 'Authentication is required')
    await authApi.logout(accessToken)
    await clearSession()
  }, [accessToken, clearSession])

  const changeOwnPassword = useCallback(async (currentPassword: string, newPassword: string) => {
    if (!accessToken) throw new AuthApiError(401, 'AUTH_UNAUTHENTICATED', 'Authentication is required')
    await authApi.changeOwnPassword(accessToken, currentPassword, newPassword)
    await clearSession()
  }, [accessToken, clearSession])

  const can = useCallback((permission?: Permission) => !currentUser?.mustChangePassword && hasPermission(currentUser?.permissions ?? [], permission), [currentUser])
  const canAny = useCallback((permissions?: readonly Permission[]) => !currentUser?.mustChangePassword && hasAnyPermission(currentUser?.permissions ?? [], permissions), [currentUser])
  const authorizationScopeKey = useMemo(() => authorizationScope(currentUser), [currentUser])
  const retryAuthorization = useCallback(() => setRetrySequence((value) => value + 1), [])
  const workspaces = useMemo(() => availableWorkspaces(currentUser?.roles ?? [], currentUser?.permissions ?? []), [currentUser])
  const selectWorkspace = useCallback((workspaceId: WorkspaceDefinition['id']) => {
    if (!currentUser) return
    const workspace = availableWorkspaces(currentUser.roles, currentUser.permissions).find((candidate) => candidate.id === workspaceId)
    if (!workspace) return
    window.sessionStorage.setItem(workspaceSessionKey(currentUser.id), workspace.id)
    setActiveWorkspace(workspace)
  }, [currentUser])

  const value = useMemo<AuthContextValue>(() => ({
    currentUser,
    authorizationScopeKey,
    accessToken,
    isLoading,
    authorizationFreshness: freshness.status,
    activeWorkspace,
    workspaces,
    selectWorkspace,
    retryAuthorization,
    login,
    logout,
    changeOwnPassword,
    can,
    canAny,
  }), [accessToken, activeWorkspace, authorizationScopeKey, can, canAny, changeOwnPassword, currentUser, freshness.status, isLoading, login, logout, retryAuthorization, selectWorkspace, workspaces])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
