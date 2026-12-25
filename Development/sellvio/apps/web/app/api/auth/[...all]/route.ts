const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8787";

const MUTATING_METHODS = new Set(["POST", "PUT", "DELETE", "PATCH"]);

function getAllowedOrigins(): Set<string> {
  return new Set(
    [
      "http://localhost:3000",
      process.env.NEXT_PUBLIC_APP_URL,
      process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "",
    ].filter((v): v is string => Boolean(v))
  );
}

function extractOrigin(headerValue: string | null): string | null {
  if (!headerValue) return null;
  try {
    const url = new URL(headerValue);
    return url.origin;
  } catch {
    return null;
  }
}

function requestOrigin(req: Request): string | null {
  // Same-origin requests are always CSRF-safe, whatever domain the app is
  // served on (custom domains, vercel.app previews). Vercel/proxies put the
  // public host in x-forwarded-host.
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  if (!host) return null;
  const proto = req.headers.get("x-forwarded-proto") || "https";
  return `${proto}://${host}`;
}

function isValidOrigin(req: Request): boolean {
  // Only enforce CSRF on mutating methods
  if (!MUTATING_METHODS.has(req.method)) return true;

  const allowed = getAllowedOrigins();
  const self = requestOrigin(req);
  const origin = req.headers.get("origin");
  if (origin && (allowed.has(origin) || origin === self)) return true;

  // Fall back to Referer header if Origin is missing
  const refererOrigin = extractOrigin(req.headers.get("referer"));
  if (refererOrigin && (allowed.has(refererOrigin) || refererOrigin === self))
    return true;

  return false;
}

async function handler(req: Request) {
  if (!isValidOrigin(req)) {
    return new Response(JSON.stringify({ error: "Forbidden" }), {
      status: 403,
      headers: { "Content-Type": "application/json" },
    });
  }
  const url = new URL(req.url);
  const path = url.pathname;
  const search = url.search;
  const targetUrl = `${API_URL}${path}${search}`;

  const headers = new Headers();
  headers.set("Content-Type", req.headers.get("Content-Type") || "application/json");
  headers.set("Origin", API_URL);

  const cookie = req.headers.get("cookie");
  if (cookie) headers.set("cookie", cookie);

  let body: string | undefined;
  if (req.method !== "GET" && req.method !== "HEAD") {
    body = await req.text();
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30000);

    const res = await fetch(targetUrl, {
      method: req.method,
      headers,
      body,
      signal: controller.signal,
    });
    clearTimeout(timeout);

    // Read body fully — don't stream (prevents hanging connections)
    const responseBody = await res.text();

    const responseHeaders = new Headers();
    responseHeaders.set("Content-Type", res.headers.get("Content-Type") || "application/json");

    // Forward Set-Cookie headers
    res.headers.forEach((value, key) => {
      if (key.toLowerCase() === "set-cookie") {
        const fixedCookie = value
          .replace(/Domain=[^;]+;?\s*/gi, "")
          .replace(/SameSite=[^;]+;?\s*/gi, "SameSite=Lax; ");
        responseHeaders.append(key, fixedCookie);
      }
    });

    return new Response(responseBody, {
      status: res.status,
      headers: responseHeaders,
    });
  } catch {
    // On timeout/error, return null session
    return new Response(JSON.stringify(null), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
}

export const GET = handler;
export const POST = handler;
export const OPTIONS = () => new Response(null, { status: 204 });
