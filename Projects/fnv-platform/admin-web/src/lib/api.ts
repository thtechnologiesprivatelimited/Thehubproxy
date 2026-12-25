/**
 * Thin fetch wrapper for the platform API.
 *
 * - Adds `Authorization: Bearer <token>` when a token is present.
 * - Adds a generated `Idempotency-Key` header on mutating requests.
 * - Normalizes non-2xx responses into `ApiError` with a stable shape.
 *
 * Tokens live in module memory (fast path) and are mirrored to
 * localStorage so a page reload keeps the session.
 */

import { handleMock } from './mockData'

const ACCESS_KEY = 'fnv.accessToken'
const REFRESH_KEY = 'fnv.refreshToken'

let accessToken: string | null = localStorage.getItem(ACCESS_KEY)
let refreshToken: string | null = localStorage.getItem(REFRESH_KEY)

export function setTokens(access: string, refresh: string): void {
  accessToken = access
  refreshToken = refresh
  localStorage.setItem(ACCESS_KEY, access)
  localStorage.setItem(REFRESH_KEY, refresh)
}

export function clearTokens(): void {
  accessToken = null
  refreshToken = null
  localStorage.removeItem(ACCESS_KEY)
  localStorage.removeItem(REFRESH_KEY)
}

export function getAccessToken(): string | null {
  return accessToken
}

export function getRefreshToken(): string | null {
  return refreshToken
}

/**
 * The signed-in user's id, read from the access token's `sub` claim.
 *
 * Decoded, NOT verified — the server verifies. This exists only so a screen can
 * tell "you" from "someone else"; never gate anything that matters on it, since
 * anyone can edit their own localStorage.
 *
 * Used so the Employees screen does not offer you a Deactivate button on your
 * own row: the server refuses that with a 409 (you would end your own session
 * and, as the last Admin, lock the tenant out), and a button whose only outcome
 * is an error is worse than no button.
 */
export function getCurrentUserId(): string | null {
  const token = accessToken
  if (!token) return null
  const payload = token.split('.')[1]
  if (!payload) return null
  try {
    // base64url → base64 before atob; JWT payloads are not padded.
    const b64 = payload.replace(/-/g, '+').replace(/_/g, '/')
    const json = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))
    const sub: unknown = JSON.parse(json).sub
    return typeof sub === 'string' && sub !== '' ? sub : null
  } catch {
    return null
  }
}

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly details: unknown

  constructor(status: number, code: string, message: string, details: unknown = null) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.details = details
  }
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/**
 * Demo mode (VITE_MOCK_AUTH=1): API calls are served from in-memory
 * fixtures in ./mockData instead of the network, so the whole admin
 * works without a backend. Auth endpoints are excluded — mock auth is
 * short-circuited in lib/auth before it ever reaches here.
 */
const MOCK_API = import.meta.env.VITE_MOCK_AUTH === '1'

/**
 * Prefix put in front of every API path, so the SPA can be served from one
 * place while its backend is mounted somewhere else (e.g. the app at
 * /adminnilgiri with the API at /adminnilgiri-api). Empty by default, which
 * keeps dev on Vite's /api proxy and a root deployment on same-origin /api.
 * Set at build time with VITE_API_BASE; a trailing slash is tolerated.
 */
export const API_BASE = (import.meta.env.VITE_API_BASE ?? '').replace(/\/+$/, '')

export interface ApiOptions {
  method?: string
  /**
   * Request body. Presence implies POST unless `method` is set.
   * Plain values are JSON-encoded; a FormData instance is sent as
   * multipart (Content-Type left to the browser so the boundary is set).
   */
  body?: unknown
  headers?: Record<string, string>
  signal?: AbortSignal
}

export async function api<T>(path: string, options: ApiOptions = {}): Promise<T> {
  const method = (
    options.method ?? (options.body !== undefined ? 'POST' : 'GET')
  ).toUpperCase()

  if (MOCK_API && path.startsWith('/api/v1/') && !path.startsWith('/api/v1/auth')) {
    return handleMock(method, path, options.body) as Promise<T>
  }

  const isFormData = options.body instanceof FormData

  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...options.headers,
  }
  if (options.body !== undefined && !isFormData) {
    headers['Content-Type'] = 'application/json'
  }
  if (accessToken) {
    headers['Authorization'] = `Bearer ${accessToken}`
  }
  if (MUTATING_METHODS.has(method)) {
    headers['Idempotency-Key'] = crypto.randomUUID()
  }

  let res: Response
  try {
    res = await fetch(API_BASE + path, {
      method,
      headers,
      body: isFormData
        ? (options.body as FormData)
        : options.body !== undefined
          ? JSON.stringify(options.body)
          : undefined,
      signal: options.signal,
    })
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server')
  }

  if (!res.ok) {
    throw await normalizeError(res)
  }
  if (res.status === 204) {
    return undefined as T
  }
  return (await res.json()) as T
}

/**
 * Fetch an authenticated media asset (a grading video or packing evidence
 * photo/video) and return a blob: object URL to point a <video>/<img> at. The
 * bytes require the Bearer token, which a bare `src=` cannot send, so this
 * downloads them with auth. The caller must `URL.revokeObjectURL()` it when done.
 */
/**
 * Fetches an authenticated asset as an object URL.
 *
 * `path` overrides the default /media/{id} route. The goods-in gate proof is
 * served from its own Admin-only route instead, because /media is GRD-scoped
 * and a Supervisor can read it — see backend stk/gate.go.
 */
export async function fetchMediaObjectUrl(
  mediaId: string,
  signal?: AbortSignal,
  path?: string,
): Promise<string> {
  if (MOCK_API) {
    throw new ApiError(0, 'MOCK', 'Media preview is not available in demo mode')
  }
  const headers: Record<string, string> = {}
  if (accessToken) headers['Authorization'] = `Bearer ${accessToken}`
  let res: Response
  try {
    res = await fetch(`${API_BASE}${path ?? `/api/v1/media/${mediaId}`}`, { headers, signal })
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server')
  }
  if (!res.ok) throw await normalizeError(res)
  return URL.createObjectURL(await res.blob())
}

/**
 * Accepts common error body shapes —
 * `{ message }`, `{ error: "..." }`, `{ error: { code, message, details } }` —
 * and folds them into a single ApiError.
 */
async function normalizeError(res: Response): Promise<ApiError> {
  let code = `HTTP_${res.status}`
  let message = res.statusText || `Request failed with status ${res.status}`
  let details: unknown = null

  try {
    const data: unknown = await res.json()
    if (data && typeof data === 'object') {
      const body = data as Record<string, unknown>
      const err = body['error']
      if (typeof err === 'string') {
        message = err
      } else if (err && typeof err === 'object') {
        const e = err as Record<string, unknown>
        if (typeof e['message'] === 'string') message = e['message']
        if (typeof e['code'] === 'string') code = e['code']
        if ('details' in e) details = e['details']
      }
      if (typeof body['message'] === 'string') message = body['message']
      if (typeof body['code'] === 'string') code = body['code']
      if (details === null && 'details' in body) details = body['details']
      // Some endpoints put extra flags beside `error` (e.g. the import
      // duplicate 409 carries `duplicate` and `choices`). Keep the whole
      // parsed body reachable when no explicit details field exists.
      if (details === null) details = body
    }
  } catch {
    // Non-JSON error body; keep the HTTP-derived defaults.
  }

  return new ApiError(res.status, code, message, details)
}

/**
 * POST a multipart form to an authenticated endpoint.
 *
 * The goods-in gate takes a count, a note and an optional photo in one request
 * (see backend stk/gate.go), so it cannot use the JSON helper. Content-Type is
 * deliberately unset: the browser appends the multipart boundary, and setting
 * it by hand produces a body the server cannot split.
 */
export async function apiForm<T>(path: string, form: FormData): Promise<T> {
  // In demo mode the mock layer answers uploads too, so file-driven screens
  // (e.g. GRN reconciliation) render their result without a live backend.
  if (MOCK_API && path.startsWith('/api/v1/') && !path.startsWith('/api/v1/auth')) {
    return handleMock('POST', path, form) as Promise<T>
  }
  const headers: Record<string, string> = { 'Idempotency-Key': crypto.randomUUID() }
  if (accessToken) headers['Authorization'] = `Bearer ${accessToken}`
  let res: Response
  try {
    res = await fetch(`${API_BASE}${path}`, { method: 'POST', headers, body: form })
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server')
  }
  if (!res.ok) throw await normalizeError(res)
  return (await res.json()) as T
}
