// Where the browser keeps credentials.
//
// The access token lives in memory only, so a page reload drops it and it can
// never be read out of storage by injected script. The refresh token has to
// survive a reload for "stay signed in" to mean anything, and today it sits in
// localStorage.
//
// THIS IS A LOCAL-DEVELOPMENT COMPROMISE. Before this app is served to anyone,
// the refresh token must move to an HttpOnly cookie set by the API (see
// docs/WEB_APP_PLAN.md section R.2, items 4 to 6). Everything that touches a
// token goes through this module precisely so that swap is one file, not a
// grep across the codebase.

const REFRESH_KEY = "bytebox.refresh";

let accessToken: string | null = null;
let accessExpiresAt = 0;

export const tokens = {
  get access(): string | null {
    return accessToken;
  },

  get refresh(): string | null {
    try {
      return localStorage.getItem(REFRESH_KEY);
    } catch {
      return null;
    }
  },

  /** True when we hold a refresh token, so a session is worth trying to restore. */
  get restorable(): boolean {
    return !!this.refresh;
  },

  /** Access tokens are short-lived; refresh a little before the server expires them. */
  get accessNearlyExpired(): boolean {
    return !accessToken || Date.now() > accessExpiresAt - 30_000;
  },

  set(access: string, refresh: string, expiresInSeconds: number) {
    accessToken = access;
    accessExpiresAt = Date.now() + expiresInSeconds * 1000;
    try {
      localStorage.setItem(REFRESH_KEY, refresh);
    } catch {
      // Private mode or storage disabled. The session still works until reload.
    }
  },

  clear() {
    accessToken = null;
    accessExpiresAt = 0;
    try {
      localStorage.removeItem(REFRESH_KEY);
    } catch {
      // Nothing to do.
    }
  },
};
