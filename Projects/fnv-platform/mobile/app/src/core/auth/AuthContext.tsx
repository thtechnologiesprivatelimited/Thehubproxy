import AsyncStorage from '@react-native-async-storage/async-storage';
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AppState } from 'react-native';
import { createAuthRepository } from './repository';
import { AuthExpired } from './types';
import type { AuthRepository, AuthSession, User } from './types';

const SESSION_STORAGE_KEY = 'fnv.auth.session';

export type AuthStatus = 'loading' | 'unauthenticated' | 'authenticated';

export interface AuthContextValue {
  status: AuthStatus;
  user: User | null;
  accessToken: string | null;
  login(phone: string, password: string): Promise<void>;
  logout(): Promise<void>;
  /** Re-reads live permissions; safe to call at any time. */
  refresh(): Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({
  children,
  repository,
}: {
  children: React.ReactNode;
  repository?: AuthRepository;
}) {
  const repo = useMemo(() => repository ?? createAuthRepository(), [repository]);
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [session, setSession] = useState<AuthSession | null>(null);
  // refresh() reads through this so its identity stays stable — otherwise the
  // AppState subscription below would tear down and re-fire on every change.
  const sessionRef = useRef<AuthSession | null>(null);
  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  // Restore a persisted session on launch.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(SESSION_STORAGE_KEY);
        if (cancelled) return;
        if (raw) {
          const parsed = JSON.parse(raw) as AuthSession;
          if (parsed && parsed.user && parsed.accessToken) {
            setSession(parsed);
            setStatus('authenticated');
            return;
          }
        }
        setStatus('unauthenticated');
      } catch {
        if (!cancelled) setStatus('unauthenticated');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * Reconcile the cached permission set with the server's. A role edited in
   * the admin panel takes effect server-side on the next request, so without
   * this the phone keeps offering screens the API now refuses (and hides ones
   * it would allow). A network failure is left alone deliberately — the app is
   * built to keep working offline on yesterday's session.
   */
  const refresh = useCallback(async () => {
    const current = sessionRef.current;
    if (!current) return;
    try {
      const fresh = await repo.me(current.accessToken);
      const next: AuthSession = { ...current, user: { ...current.user, ...fresh } };
      if (JSON.stringify(next.user) === JSON.stringify(current.user)) return;
      setSession(next);
      await AsyncStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(next));
    } catch (e) {
      // Only a definitive server rejection ends the session; a network error
      // must not sign out a supervisor standing in a mandi with no signal.
      if (e instanceof AuthExpired) {
        setSession(null);
        setStatus('unauthenticated');
        await AsyncStorage.removeItem(SESSION_STORAGE_KEY);
      }
    }
  }, [repo]);

  // On launch once authenticated, and whenever the app returns to the
  // foreground — the moment a supervisor is most likely to have just been
  // given (or denied) a screen.
  useEffect(() => {
    if (status !== 'authenticated') return undefined;
    void refresh();
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') void refresh();
    });
    return () => sub.remove();
  }, [status, refresh]);

  const login = useCallback(
    async (phone: string, password: string) => {
      const next = await repo.login(phone, password);
      setSession(next);
      setStatus('authenticated');
      await AsyncStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(next));
    },
    [repo],
  );

  const logout = useCallback(async () => {
    try {
      await repo.logout();
    } finally {
      setSession(null);
      setStatus('unauthenticated');
      await AsyncStorage.removeItem(SESSION_STORAGE_KEY);
    }
  }, [repo]);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      user: session?.user ?? null,
      accessToken: session?.accessToken ?? null,
      login,
      logout,
      refresh,
    }),
    [status, session, login, logout, refresh],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}
