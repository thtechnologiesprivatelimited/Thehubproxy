const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8787";

async function handler(req: Request) {
  const url = new URL(req.url);
  const targetUrl = `${API_URL}${url.pathname.replace("/api/integrations", "/integrations")}${url.search}`;

  const headers = new Headers();
  headers.set("Content-Type", req.headers.get("Content-Type") || "application/json");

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
      // Do not follow redirects here. OAuth handoffs (Amazon, Shopify) answer
      // with a 302 that the *browser* has to follow; swallowing it server-side
      // would fetch Amazon's consent page and hand back its HTML on our origin.
      redirect: "manual",
    });
    clearTimeout(timeout);

    const responseBody = await res.text();

    const responseHeaders = new Headers();
    responseHeaders.set("Content-Type", res.headers.get("Content-Type") || "application/json");

    res.headers.forEach((value, key) => {
      if (key.toLowerCase() === "set-cookie") {
        const fixedCookie = value
          .replace(/Domain=[^;]+;?\s*/gi, "")
          .replace(/SameSite=[^;]+;?\s*/gi, "SameSite=Lax; ");
        responseHeaders.append(key, fixedCookie);
      }
    });

    // Pass redirects to the browser so it can walk the OAuth flow itself.
    const location = res.headers.get("location");
    if (location && res.status >= 300 && res.status < 400) {
      responseHeaders.set("Location", location);
      return new Response(null, { status: res.status, headers: responseHeaders });
    }

    return new Response(responseBody, {
      status: res.status,
      headers: responseHeaders,
    });
  } catch {
    return new Response(JSON.stringify({ error: "API unavailable" }), {
      status: 503,
      headers: { "Content-Type": "application/json" },
    });
  }
}

export const GET = handler;
export const POST = handler;
export const OPTIONS = () => new Response(null, { status: 204 });
