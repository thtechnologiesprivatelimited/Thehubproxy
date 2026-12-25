import type { Context, Next } from "hono";
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";

// ---------------------------------------------------------------------------
// In-memory fallback (used when Upstash env vars are not configured)
// ---------------------------------------------------------------------------

const defaultWindowMs = 60 * 1000; // 1 minute

type RateStore = Map<string, { count: number; resetAt: number }>;
const stores: Record<string, RateStore> = {};

function getStore(name: string): RateStore {
  if (!stores[name]) stores[name] = new Map();
  return stores[name]!;
}

// Clean up expired entries periodically
setInterval(() => {
  const now = Date.now();
  for (const store of Object.values(stores)) {
    for (const [key, val] of store) {
      if (val.resetAt < now) store.delete(key);
    }
  }
}, 60_000);

// ---------------------------------------------------------------------------
// Upstash Redis rate limiter (created lazily, once)
// ---------------------------------------------------------------------------

let redis: Redis | null = null;
const upstashLimiters: Record<string, Ratelimit> = {};

function getUpstashLimiter(name: string, limit: number, windowMs: number): Ratelimit | null {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;

  const key = `${name}:${limit}:${windowMs}`;
  if (!upstashLimiters[key]) {
    if (!redis) {
      redis = new Redis({ url, token });
    }
    upstashLimiters[key] = new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(limit, `${windowMs} ms`),
      prefix: `ratelimit:${name}`,
    });
  }
  return upstashLimiters[key]!;
}

// ---------------------------------------------------------------------------
// Shared IP extraction
// ---------------------------------------------------------------------------

function getClientIp(c: Context): string {
  return (
    c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ||
    c.req.header("x-real-ip") ||
    "unknown"
  );
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function rateLimiter(opts: { name: string; limit: number; windowMs?: number }) {
  const window = opts.windowMs || defaultWindowMs;

  return async (c: Context, next: Next) => {
    const ip = getClientIp(c);
    const upstash = getUpstashLimiter(opts.name, opts.limit, window);

    if (upstash) {
      // ---- Upstash Redis path ----
      const { success, limit, remaining, reset } = await upstash.limit(ip);

      c.header("X-RateLimit-Limit", String(limit));
      c.header("X-RateLimit-Remaining", String(remaining));

      if (!success) {
        const retryAfter = Math.max(0, Math.ceil((reset - Date.now()) / 1000));
        c.header("Retry-After", String(retryAfter));
        return c.json({ error: "Too many requests. Please try again later." }, 429);
      }

      await next();
      return;
    }

    // ---- In-memory fallback path ----
    const store = getStore(opts.name);
    const now = Date.now();
    const entry = store.get(ip);

    if (!entry || entry.resetAt < now) {
      store.set(ip, { count: 1, resetAt: now + window });
      c.header("X-RateLimit-Limit", String(opts.limit));
      c.header("X-RateLimit-Remaining", String(opts.limit - 1));
      await next();
      return;
    }

    entry.count++;

    if (entry.count > opts.limit) {
      c.header("X-RateLimit-Limit", String(opts.limit));
      c.header("X-RateLimit-Remaining", "0");
      c.header("Retry-After", String(Math.ceil((entry.resetAt - now) / 1000)));
      return c.json({ error: "Too many requests. Please try again later." }, 429);
    }

    c.header("X-RateLimit-Limit", String(opts.limit));
    c.header("X-RateLimit-Remaining", String(opts.limit - entry.count));
    await next();
    return;
  };
}
