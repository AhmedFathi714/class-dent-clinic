import { createContext } from 'react'
import type { CurrentUser, Permission } from '../../../shared/types/auth'
import type { AuthorizationFreshnessStatus } from './authorizationFreshness'
import type { WorkspaceDefinition } from './workspaceRouting'

export interface AuthContextValue {
  currentUser: CurrentUser | null
  authorizationScopeKey: string
  accessToken: string | null
  isLoading: boolean
  authorizationFreshness: AuthorizationFreshnessStatus
  activeWorkspace: WorkspaceDefinition | null
  workspaces: WorkspaceDefinition[]
  selectWorkspace: (workspaceId: WorkspaceDefinition['id']) => void
  retryAuthorization: () => void
  login: (identifier: string, password: string) => Promise<CurrentUser>
  logout: () => Promise<void>
  changeOwnPassword: (currentPassword: string, newPassword: string) => Promise<void>
  can: (permission?: Permission) => boolean
  canAny: (permissions?: readonly Permission[]) => boolean
}

export const AuthContext = createContext<AuthContextValue | null>(null)
