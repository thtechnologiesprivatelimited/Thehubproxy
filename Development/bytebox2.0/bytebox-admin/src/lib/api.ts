import type {
  AppConfig,
  Audience,
  Campaign,
  CampaignInput,
  AdminUser,
  Segment,
  AnalyticsOverview,
  TimeseriesPoint,
  StorageBreakdown,
  FilesBreakdown,
  TopUser,
  FunnelStage,
  SystemHealth,
  FeatureAdoption,
  AdminUserRow,
  AdminUserDetail,
} from "./types";

const BASE = import.meta.env.VITE_API_BASE ?? "http://localhost:8080";

const TOKEN_KEY = "bytebox.admin.token";

export const auth = {
  get token(): string | null {
    return localStorage.getItem(TOKEN_KEY);
  },
  set(token: string) {
    localStorage.setItem(TOKEN_KEY, token);
  },
  clear() {
    localStorage.removeItem(TOKEN_KEY);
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

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Content-Type", "application/json");
  const token = auth.token;
  if (token) headers.set("X-Internal-Token", token);

  const res = await fetch(`${BASE}${path}`, { ...init, headers });

  if (res.status === 401) {
    auth.clear();
    throw new ApiError(401, "unauthorized", "Invalid or expired admin token");
  }
  if (res.status === 204) return undefined as T;

  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = (body as { error?: { code: string; message: string } }).error;
    throw new ApiError(res.status, err?.code ?? "error", err?.message ?? res.statusText);
  }
  return body as T;
}

const qs = (params: Record<string, string | number | undefined>) => {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "") sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
};

export const api = {
  // Validates the pasted token. Throws on 401.
  ping: () => request<{ ok: boolean }>("/v1/admin/ping"),

  // Force update / version gate
  getAppConfig: () => request<AppConfig>("/v1/admin/app-config"),
  updateAppConfig: (cfg: AppConfig) =>
    request<AppConfig>("/v1/admin/app-config", {
      method: "PUT",
      body: JSON.stringify(cfg),
    }),

  // Notification campaigns
  listCampaigns: (opts: { status?: string; q?: string; limit?: number; offset?: number } = {}) =>
    request<{ campaigns: Campaign[] }>(`/v1/admin/notifications${qs(opts)}`),
  getCampaign: (id: string) => request<Campaign>(`/v1/admin/notifications/${id}`),
  createCampaign: (input: CampaignInput) =>
    request<Campaign>("/v1/admin/notifications", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  updateCampaign: (id: string, input: CampaignInput) =>
    request<Campaign>(`/v1/admin/notifications/${id}`, {
      method: "PUT",
      body: JSON.stringify(input),
    }),
  deleteCampaign: (id: string) =>
    request<unknown>(`/v1/admin/notifications/${id}`, { method: "DELETE" }),
  sendCampaign: (id: string) =>
    request<{ status: string }>(`/v1/admin/notifications/${id}/send`, { method: "POST" }),
  resendCampaign: (id: string) =>
    request<Campaign>(`/v1/admin/notifications/${id}/resend`, { method: "POST" }),

  audience: (segment: Segment, userIds: string[] = []) =>
    request<Audience>(
      `/v1/admin/notifications/audience${qs({ segment, user_ids: userIds.join(",") })}`,
    ),

  searchUsers: (q: string) =>
    request<{ users: AdminUser[] }>(`/v1/admin/users${qs({ q, limit: 20 })}`),

  // User management
  listUsers: (opts: { q?: string; status?: string; plan?: string; limit?: number; offset?: number } = {}) =>
    request<{ users: AdminUserRow[]; total: number }>(`/v1/admin/users/list${qs(opts)}`),
  getUser: (id: string) => request<AdminUserDetail>(`/v1/admin/users/${id}`),
  setUserPlan: (id: string, plan: string) =>
    request<unknown>(`/v1/admin/users/${id}/plan`, { method: "PATCH", body: JSON.stringify({ plan }) }),
  setUserStatus: (id: string, status: string) =>
    request<unknown>(`/v1/admin/users/${id}/status`, { method: "PATCH", body: JSON.stringify({ status }) }),
  deleteUser: (id: string) => request<unknown>(`/v1/admin/users/${id}`, { method: "DELETE" }),

  // Analytics (first-party). Range params are YYYY-MM-DD.
  analyticsOverview: () =>
    request<AnalyticsOverview>("/v1/admin/analytics/overview"),
  analyticsTimeseries: (from: string, to: string) =>
    request<{ series: TimeseriesPoint[] }>(`/v1/admin/analytics/timeseries${qs({ from, to })}`),
  analyticsStorage: () => request<StorageBreakdown>("/v1/admin/analytics/storage"),
  analyticsFiles: (from?: string) =>
    request<FilesBreakdown>(`/v1/admin/analytics/files${qs({ from })}`),
  analyticsTopUsers: (metric: "storage" | "downloads", from?: string, limit = 20) =>
    request<{ metric: string; users: TopUser[] }>(
      `/v1/admin/analytics/users/top${qs({ metric, from, limit })}`,
    ),
  analyticsFunnel: () => request<{ stages: FunnelStage[] }>("/v1/admin/analytics/funnel"),
  analyticsUpgradeFunnel: (from?: string) =>
    request<{ stages: FunnelStage[] }>(`/v1/admin/analytics/upgrade-funnel${qs({ from })}`),
  analyticsFeatureAdoption: (from?: string) =>
    request<FeatureAdoption>(`/v1/admin/analytics/feature-adoption${qs({ from })}`),
  analyticsEvents: (from?: string) =>
    request<{ events: { name: string; count: number }[] }>(`/v1/admin/analytics/events${qs({ from })}`),
  analyticsEventBreakdown: (name: string, prop: string, from?: string) =>
    request<{ name: string; prop: string; breakdown: { value: string; count: number }[] }>(
      `/v1/admin/analytics/events${qs({ name, prop, from })}`,
    ),
  analyticsSystem: () => request<SystemHealth>("/v1/admin/analytics/system"),

  // Streams a CSV export to a browser download (server sets ?format=csv).
  downloadCsv: async (path: string, filename: string): Promise<void> => {
    const headers = new Headers();
    if (auth.token) headers.set("X-Internal-Token", auth.token);
    const res = await fetch(`${BASE}${path}`, { headers });
    if (!res.ok) throw new ApiError(res.status, "export_failed", "Export failed");
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  },

  // Uploads an image and returns a public URL usable as a notification banner.
  // Uses FormData directly so the browser sets the multipart boundary itself.
  uploadImage: async (file: File): Promise<{ url: string }> => {
    const fd = new FormData();
    fd.append("file", file);
    const headers = new Headers();
    if (auth.token) headers.set("X-Internal-Token", auth.token);
    const res = await fetch(`${BASE}/v1/admin/uploads/image`, {
      method: "POST",
      headers,
      body: fd,
    });
    if (res.status === 401) {
      auth.clear();
      throw new ApiError(401, "unauthorized", "Invalid or expired admin token");
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = (body as { error?: { code: string; message: string } }).error;
      throw new ApiError(res.status, err?.code ?? "error", err?.message ?? "Upload failed");
    }
    return body as { url: string };
  },
};

export { BASE };
