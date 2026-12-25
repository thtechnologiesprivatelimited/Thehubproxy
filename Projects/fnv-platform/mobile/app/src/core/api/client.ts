import { handleMockRequest, isMockApiEnabled } from './mockServer';
import { uuid } from './uuid';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

const MUTATING_METHODS: HttpMethod[] = ['POST', 'PUT', 'PATCH', 'DELETE'];

export interface RequestOptions {
  method?: HttpMethod;
  body?: unknown;
  headers?: Record<string, string>;
  /** Overrides the auto-generated Idempotency-Key (the outbox passes opId). */
  idempotencyKey?: string;
}

export interface ApiResponse<T = unknown> {
  ok: boolean;
  status: number;
  /** Parsed JSON body — also present on non-2xx responses whose body carries
   * structured detail (e.g. the 422 requiresConfirmation payload). */
  data?: T;
  /** Normalized error message for non-2xx responses ({error} body or HTTP fallback). */
  error?: string;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface ApiClientConfig {
  baseUrl?: string;
  /** Supplies the bearer token; return null when unauthenticated. */
  getToken?: () => string | null | Promise<string | null>;
  fetchFn?: typeof fetch;
  /**
   * When true, known /api/v1 paths are served by the in-memory mockServer
   * (unknown paths still hit the network). Defaults to the same switch as
   * mock auth (EXPO_PUBLIC_MOCK_AUTH !== '0').
   */
  mockMode?: boolean;
}

export class ApiClient {
  private readonly baseUrl: string;
  private readonly getToken?: ApiClientConfig['getToken'];
  private readonly fetchFn: typeof fetch;
  private readonly mockMode: boolean;

  constructor(config: ApiClientConfig = {}) {
    this.baseUrl = config.baseUrl ?? process.env.EXPO_PUBLIC_API_BASE ?? '';
    this.getToken = config.getToken;
    this.fetchFn = config.fetchFn ?? fetch;
    this.mockMode = config.mockMode ?? isMockApiEnabled();
  }

  /**
   * Low-level send: resolves with a normalized ApiResponse for any HTTP
   * status; only rejects on network failure. The SyncEngine relies on that
   * distinction to tell "server rejected the op" from "we are offline".
   */
  async send<T = unknown>(path: string, options: RequestOptions = {}): Promise<ApiResponse<T>> {
    const method: HttpMethod = options.method ?? 'GET';

    if (this.mockMode) {
      const mocked = await handleMockRequest(path, method, options.body);
      if (mocked) return mocked as ApiResponse<T>;
    }

    // React Native FormData must go through untouched: no JSON serialization
    // and no manual Content-Type (fetch sets the multipart boundary itself).
    const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;

    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...options.headers,
    };
    if (options.body !== undefined && !isFormData && headers['Content-Type'] === undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (this.getToken) {
      const token = await this.getToken();
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
    }
    if (MUTATING_METHODS.includes(method) && headers['Idempotency-Key'] === undefined) {
      headers['Idempotency-Key'] = options.idempotencyKey ?? uuid();
    }

    const res = await this.fetchFn(`${this.baseUrl}${path}`, {
      method,
      headers,
      body:
        options.body === undefined
          ? undefined
          : isFormData
            ? (options.body as FormData)
            : JSON.stringify(options.body),
    });

    const text = await res.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      parsed = undefined;
    }

    if (res.ok) {
      return { ok: true, status: res.status, data: parsed as T };
    }
    const error =
      parsed && typeof parsed === 'object' && typeof (parsed as { error?: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : `HTTP ${res.status}`;
    // Keep the parsed body: 422 responses carry structured detail callers need.
    return { ok: false, status: res.status, error, data: parsed as T };
  }

  /** JSON convenience wrapper: throws ApiError on non-2xx responses. */
  async request<T = unknown>(path: string, options: RequestOptions = {}): Promise<T> {
    const res = await this.send<T>(path, options);
    if (!res.ok) {
      throw new ApiError(res.error ?? `HTTP ${res.status}`, res.status);
    }
    return res.data as T;
  }
}
