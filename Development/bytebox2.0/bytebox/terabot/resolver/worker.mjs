// TeraBox resolver — Cloudflare Worker.
//
// GET /?mode=resolve&url=<share url>
//   -> { ok:true, name, size, fs_id, md5, cdn_url }
//   -> { ok:false, error:"<code>" }
//
// Holds the ndus cookie POOL server-side (env.NDUS_POOL), so the ByteBox Go
// worker that calls this stays credential-free and exits from Cloudflare IPs
// (not your datacenter IP, which TeraBox rate-limits). Wraps the same resolve()
// used by the local probe, so what the probe proves is what runs in prod.

import { resolve, ResolveError } from "../src/resolve.mjs";

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

// Cookie pool: newline- or comma-separated ndus values (a rotating set of free
// accounts). Shuffled per request so no single cookie carries all the load.
function cookiePool(env) {
  const raw = env.NDUS_POOL || env.NDUS || "";
  const list = raw.split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

// Only these failures are worth trying the next cookie; the rest are properties
// of the share itself (region lock, password, no files) and won't change.
const COOKIE_RETRY = new Set(["verify_required", "jstoken_expired", "no_jstoken", "domain_switch"]);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (env.RESOLVER_SECRET && request.headers.get("X-Resolver-Token") !== env.RESOLVER_SECRET) {
      return json({ ok: false, error: "unauthorized" }, 401);
    }

    const mode = url.searchParams.get("mode") || "resolve";
    if (mode !== "resolve") return json({ ok: false, error: "unsupported_mode" }, 400);

    const target = url.searchParams.get("url");
    if (!target) return json({ ok: false, error: "bad_link" }, 400);

    const cookies = cookiePool(env);
    if (!cookies.length) return json({ ok: false, error: "no_cookie_configured" }, 500);

    let lastErr = "verify_required";
    for (const ndus of cookies) {
      try {
        const r = await resolve({ url: target, ndus });
        return json({
          ok: true,
          name: r.file.name,
          size: r.file.size,
          fs_id: r.file.fs_id,
          md5: r.file.md5 || "",
          cdn_url: r.cdnUrl || "",
        });
      } catch (e) {
        lastErr = e instanceof ResolveError ? e.code : "resolver_error";
        if (!COOKIE_RETRY.has(lastErr)) break; // permanent for this share
      }
    }
    // 200 with ok:false — a resolve failure is a normal outcome, not an HTTP error.
    return json({ ok: false, error: lastErr }, 200);
  },
};
