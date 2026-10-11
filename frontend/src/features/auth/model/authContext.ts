import { createContext } from 'react'
import type { CurrentUser, Permission } from '../../../shared/types/auth'

export interface AuthContextValue {
  currentUser: CurrentUser | null
  accessToken: string | null
  isLoading: boolean
  login: (identifier: string, password: string) => Promise<CurrentUser>
  logout: () => Promise<void>
  changeOwnPassword: (currentPassword: string, newPassword: string) => Promise<void>
  can: (permission?: Permission) => boolean
  canAny: (permissions?: readonly Permission[]) => boolean
}

export const AuthContext = createContext<AuthContextValue | null>(null)
