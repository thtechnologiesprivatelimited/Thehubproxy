// All API calls go through the Next.js proxy (same domain) to avoid cross-origin cookie issues.
// The proxy at /api/trpc/* and /api/auth/* forwards requests to the backend.
export function getApiUrl(): string {
  if (typeof window !== "undefined") {
    return window.location.origin;
  }
  return process.env.NEXT_PUBLIC_API_URL || "http://localhost:8787";
}

// The API does NOT use superjson: tRPC expects plain input and returns plain
// data. Some call sites still use the legacy superjson idiom — sending
// `{json: {...}}` inputs (zod silently strips the wrapper AND every filter in
// it) and reading `result.json` off responses. Both are normalized here so
// every call site works regardless of which idiom it uses.

function unwrapJsonKey(value: unknown): unknown {
  if (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === 1 &&
    "json" in (value as Record<string, unknown>)
  ) {
    return (value as Record<string, unknown>).json;
  }
  return value;
}

function normalizePath(path: string): string {
  const qIndex = path.indexOf("?");
  if (qIndex === -1) return path;
  const base = path.slice(0, qIndex);
  const params = new URLSearchParams(path.slice(qIndex + 1));
  const input = params.get("input");
  if (input) {
    try {
      params.set("input", JSON.stringify(unwrapJsonKey(JSON.parse(input))));
    } catch {
      // leave as-is
    }
  }
  return `${base}?${params.toString()}`;
}

function normalizeBody(body: RequestInit["body"]): RequestInit["body"] {
  if (typeof body !== "string") return body;
  try {
    return JSON.stringify(unwrapJsonKey(JSON.parse(body)));
  } catch {
    return body;
  }
}

// Centralized tRPC API call helper — use this instead of raw fetch
// Default generic is `any` so untyped call sites can use the `result?.json || result`
// fallback pattern without tripping the production type check.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function apiCall<T = any>(
  path: string,
  options?: RequestInit,
): Promise<T> {
  const url = getApiUrl();
  const res = await fetch(`${url}/api/trpc/${normalizePath(path)}`, {
    credentials: "include",
    ...options,
    body: options?.body !== undefined ? normalizeBody(options.body) : undefined,
    headers: { "Content-Type": "application/json", ...options?.headers },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "Request failed");
    throw new Error(text || `API error ${res.status}`);
  }
  const json = await res.json();
  const data = json.result?.data?.json ?? json.result?.data;
  // Let legacy call sites read the payload via `.json` as well: alias the
  // object to itself under a non-enumerable `json` key.
  if (
    data &&
    typeof data === "object" &&
    !("json" in data)
  ) {
    try {
      Object.defineProperty(data, "json", { value: data, enumerable: false });
    } catch {
      // frozen object — callers using the plain shape still work
    }
  }
  return data as T;
}
