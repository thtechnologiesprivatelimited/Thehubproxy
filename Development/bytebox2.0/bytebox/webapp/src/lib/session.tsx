import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, refreshSession } from "./api";
import { tokens } from "./tokens";
import type { AuthResult, User } from "./types";

type Status = "bootstrapping" | "signed-in" | "signed-out";

interface SessionValue {
  status: Status;
  user: User | null;
  signIn: (auth: AuthResult) => void;
  signOut: () => Promise<void>;
  /** Re-reads /v1/me, e.g. after an upload changes used_bytes. */
  reload: () => Promise<void>;
  setUser: (u: User) => void;
}

const Ctx = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>("bootstrapping");
  const [user, setUser] = useState<User | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      // The access token only lives in memory, so every reload starts by
      // spending the stored refresh token for a fresh pair.
      if (!tokens.restorable) {
        if (!cancelled) setStatus("signed-out");
        return;
      }
      const ok = await refreshSession();
      if (!ok) {
        if (!cancelled) setStatus("signed-out");
        return;
      }
      try {
        const me = await api.me();
        if (cancelled) return;
        setUser(me);
        setStatus("signed-in");
      } catch {
        tokens.clear();
        if (!cancelled) setStatus("signed-out");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const signIn = useCallback((auth: AuthResult) => {
    tokens.set(auth.access_token, auth.refresh_token, auth.expires_in);
    setUser(auth.user);
    setStatus("signed-in");
  }, []);

  const signOut = useCallback(async () => {
    // Revoke server-side first: clearing local state alone would leave a live
    // refresh token in the database.
    try {
      await api.logout();
    } catch {
      // A failed logout must not trap the user in a signed-in shell.
    }
    tokens.clear();
    setUser(null);
    setStatus("signed-out");
  }, []);

  const reload = useCallback(async () => {
    try {
      setUser(await api.me());
    } catch {
      // Leave the last known user in place; the next request will surface it.
    }
  }, []);

  const value = useMemo<SessionValue>(
    () => ({ status, user, signIn, signOut, reload, setUser }),
    [status, user, signIn, signOut, reload],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSession must be used inside SessionProvider");
  return v;
}

/** Convenience for the many places that need a definitely-signed-in user. */
export function useUser(): User {
  const { user } = useSession();
  if (!user) throw new Error("useUser used outside an authenticated route");
  return user;
}
