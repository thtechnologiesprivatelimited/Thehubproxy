import { createContext, useCallback, useContext, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { api, clearTokens, setTokens } from './api'

export type PermissionLevel = 'none' | 'read' | 'write_own' | 'write' | 'full'

export interface AuthUser {
  id: string
  name: string
  role: string
  /** Backend module code -> permission level, e.g. { ITM: "full", ANL: "read" }. */
  permissions: Record<string, PermissionLevel>
}

interface LoginResponse {
  accessToken: string
  refreshToken: string
  user: AuthUser
}

export interface AuthContextValue {
  user: AuthUser | null
  login: (phone: string, password: string) => Promise<void>
  logout: () => void
}

const USER_KEY = 'fnv.user'

/** Every backend module code known to the platform (mock mode grants all). */
const ALL_MODULE_CODES = [
  'ITM', 'CHN', 'VND', 'IND', 'PUR', 'STK', 'GRD', 'CRT', 'PCK',
  'BAR', 'SEG', 'DSP', 'RTV', 'INV', 'ANL', 'USR', 'TEN', 'CRM',
]

export const MOCK_AUTH = import.meta.env.VITE_MOCK_AUTH === '1'

function mockAdminUser(): AuthUser {
  const permissions: Record<string, PermissionLevel> = {}
  for (const code of ALL_MODULE_CODES) {
    permissions[code] = 'full'
  }
  return { id: 'mock-admin', name: 'Admin', role: 'admin', permissions }
}

function loadStoredUser(): AuthUser | null {
  try {
    const raw = localStorage.getItem(USER_KEY)
    return raw ? (JSON.parse(raw) as AuthUser) : null
  } catch {
    return null
  }
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(loadStoredUser)

  const login = useCallback(async (phone: string, password: string) => {
    if (MOCK_AUTH) {
      // Demo mode: no backend yet. Any credentials sign in a full-access admin.
      const mock = mockAdminUser()
      setTokens('mock-access-token', 'mock-refresh-token')
      localStorage.setItem(USER_KEY, JSON.stringify(mock))
      setUser(mock)
      return
    }

    const res = await api<LoginResponse>('/api/v1/auth/login', {
      body: { phone, password },
    })
    setTokens(res.accessToken, res.refreshToken)
    localStorage.setItem(USER_KEY, JSON.stringify(res.user))
    setUser(res.user)
  }, [])

  const logout = useCallback(() => {
    clearTokens()
    localStorage.removeItem(USER_KEY)
    setUser(null)
  }, [])

  const value = useMemo<AuthContextValue>(
    () => ({ user, login, logout }),
    [user, login, logout],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider')
  }
  return ctx
}
