import type { AuthResponse, Folder, Listing, Plan, ShareView, StoreView, User } from "./types";

const BASE = import.meta.env.VITE_API_BASE ?? "http://localhost:8080";

const ACCESS_KEY = "bytebox.access";
const REFRESH_KEY = "bytebox.refresh";

export const tokens = {
  get access() {
    return localStorage.getItem(ACCESS_KEY);
  },
  get refresh() {
    return localStorage.getItem(REFRESH_KEY);
  },
  set(access: string, refresh: string) {
    localStorage.setItem(ACCESS_KEY, access);
    localStorage.setItem(REFRESH_KEY, refresh);
  },
  clear() {
    localStorage.removeItem(ACCESS_KEY);
    localStorage.removeItem(REFRESH_KEY);
  },
};

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

let refreshing: Promise<boolean> | null = null;

async function doRefresh(): Promise<boolean> {
  const rt = tokens.refresh;
  if (!rt) return false;
  if (!refreshing) {
    refreshing = fetch(`${BASE}/v1/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: rt }),
    })
      .then(async (r) => {
        if (!r.ok) return false;
        const data = (await r.json()) as AuthResponse;
        tokens.set(data.access_token, data.refresh_token);
        return true;
      })
      .catch(() => false)
      .finally(() => {
        refreshing = null;
      });
  }
  return refreshing;
}

async function request<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Content-Type", "application/json");
  if (tokens.access) headers.set("Authorization", `Bearer ${tokens.access}`);

  const res = await fetch(`${BASE}${path}`, { ...init, headers });

  if (res.status === 401 && retry && tokens.refresh) {
    if (await doRefresh()) return request<T>(path, init, false);
    tokens.clear();
  }

  if (res.status === 204) return undefined as T;

  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = (body as { error?: { code: string; message: string } }).error;
    throw new ApiError(res.status, err?.code ?? "error", err?.message ?? res.statusText);
  }
  return body as T;
}

export const api = {
  // auth
  register: (email: string, password: string, display_name: string) =>
    request<AuthResponse>("/v1/auth/register", {
      method: "POST",
      body: JSON.stringify({ email, password, display_name }),
    }),
  login: (email: string, password: string) =>
    request<AuthResponse>("/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    }),
  otpRequest: (phone: string) =>
    request<{ sent: boolean }>("/v1/auth/otp/request", {
      method: "POST",
      body: JSON.stringify({ phone }),
    }),
  otpVerify: (phone: string, code: string) =>
    request<AuthResponse>("/v1/auth/otp/verify", {
      method: "POST",
      body: JSON.stringify({ phone, code }),
    }),
  logout: () => {
    const rt = tokens.refresh;
    tokens.clear();
    return fetch(`${BASE}/v1/auth/logout`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: rt }),
    });
  },

  // account
  me: () => request<User>("/v1/me"),
  plans: () => request<{ plans: Plan[] }>("/v1/plans"),

  // public share funnel (no auth)
  getShare: (token: string) => request<ShareView>(`/v1/shares/${token}`),

  // public marketplace store preview (no auth)
  getStore: (token: string) => request<StoreView>(`/v1/market/stores/${token}`),

  // drive
  listFiles: (folder?: string) =>
    request<Listing>(`/v1/files${folder ? `?folder=${folder}` : ""}`),
  recent: () => request<{ files: Listing["files"] }>("/v1/files/recent"),
  starred: () => request<{ files: Listing["files"] }>("/v1/files/starred"),
  createFolder: (name: string, parent_id?: string) =>
    request<Folder>("/v1/folders", {
      method: "POST",
      body: JSON.stringify({ name, parent_id: parent_id ?? null }),
    }),
};

export { BASE };
