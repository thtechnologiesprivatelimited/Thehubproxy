// TeraBox share-link resolver — Phase 0 spike.
//
// Turns a TeraBox share URL (any mirror domain) into a direct, signed CDN URL
// plus file metadata, by reproducing what a browser does:
//   surl -> share page (scrape jsToken) -> share/list (with ndus cookie)
//   -> dlink -> second HEAD hop -> signed CDN url.
//
// Dependency-free (Node 18+ global fetch). Port to a Cloudflare Worker later by
// swapping process.env for env bindings — the fetch calls are identical.

const APP_ID = "250528";

// A real desktop browser UA is required; the bare Node UA is blocked.
const DESKTOP_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36";

// All of these are one Dubox backend. Allowlist so the bot never resolves a
// non-TeraBox host. Any of them can serve the API; we normalize to terabox.app.
export const SHARE_HOSTS = new Set([
  "terabox.com", "www.terabox.com",
  "terabox.app", "www.terabox.app", "dm.terabox.app",
  "1024terabox.com", "1024tera.com", "www.1024tera.com", "dm.1024tera.com",
  "teraboxapp.com", "www.teraboxapp.com",
  "teraboxlink.com", "teraboxshare.com", "www.teraboxshare.com",
  "terasharelink.com", "terasharefile.com", "terafileshare.com",
  "freeterabox.com", "www.freeterabox.com",
  "nephobox.com", "www.nephobox.com",
  "4funbox.com", "4funbox.co", "www.4funbox.com",
  "mirrobox.com", "www.mirrobox.com",
  "momerybox.com", "www.momerybox.com",
  "tibibox.com", "www.tibibox.com",
  "dubox.com",
]);

// Canonical base we make API calls against. dm.* is the freshest anonymous host.
const API_BASE = "https://www.terabox.app";

export class ResolveError extends Error {
  constructor(code, message, errno) {
    super(message);
    this.name = "ResolveError";
    this.code = code;   // machine code: verify_required | jstoken_expired | region_locked | ...
    this.errno = errno; // raw TeraBox errno when present
  }
}

// Map a TeraBox errno to a stable machine code + user-facing reason.
function errnoToError(errno) {
  switch (Number(errno)) {
    case 0: return null;
    case 400210: // "need verify_v2" (no-cookie shorturlinfo)
    case 460020: // "need verify"   (no-cookie share/list — observed live 2026-07-09)
    case 4000020:
    case 400141:
      return new ResolveError("verify_required",
        "TeraBox demands verification (bad/expired cookie, captcha, or rate-limited IP).", errno);
    case 4000023:
    case 450016:
      return new ResolveError("jstoken_expired",
        "jsToken expired — re-scrape the share page and retry.", errno);
    case -6:
      return new ResolveError("domain_switch",
        "Wrong domain — retry against the host in the Url-Domain-Prefix header.", errno);
    case 9000:
      return new ResolveError("region_locked",
        "This share is not available in the server's region.", errno);
    case -9:
      return new ResolveError("wrong_password",
        "Share is password-protected; a correct pwd is required.", errno);
    default:
      return new ResolveError("terabox_error", `TeraBox errno ${errno}.`, errno);
  }
}

// Extract the raw share token from /s/<token> or ?surl=<token>.
// Returns { token, surl, shorturl } where surl drops a leading "1" and shorturl
// keeps it (the two APIs disagree on this — verified in every reference impl).
export function extractSurl(input) {
  let token = null;
  try {
    const u = new URL(input.trim());
    if (u.searchParams.get("surl")) token = u.searchParams.get("surl");
    else {
      const m = u.pathname.match(/\/s\/([^/?#]+)/);
      if (m) token = m[1];
    }
  } catch {
    const m = String(input).match(/\/s\/([^/?#]+)/);
    if (m) token = m[1];
  }
  if (!token) throw new ResolveError("bad_link", "Could not find a share token in the URL.");
  const surl = token.startsWith("1") ? token.slice(1) : token;
  const shorturl = token.startsWith("1") ? token : "1" + token;
  return { token, surl, shorturl };
}

export function hostAllowed(input) {
  try { return SHARE_HOSTS.has(new URL(input).hostname.toLowerCase()); }
  catch { return false; }
}

// jsToken lives in obfuscated inline JS on the share page. TeraBox rotates the
// wrapper, so we try, in order: the plain marker, the newer eval()-wrapped form,
// and the account-style `window.jsToken = a` marker.
export function scrapeJsToken(html) {
  // 1) plain: ...fn%28%22<HEX>%22%29...  (URL-encoded fn("<HEX>"))
  let m = html.match(/fn%28%22([0-9A-Fa-f]+)%22%29/);
  if (m) return { token: m[1], marker: "fn%28%22" };

  // 2) decoded form actually present in the page: fn("<HEX>")
  m = html.match(/fn\("([0-9A-Fa-f]{20,})"\)/);
  if (m) return { token: m[1], marker: 'fn("' };

  // 3) newer obfuscation: eval(decodeURIComponent(`...`)) — decode then re-scan.
  m = html.match(/eval\(decodeURIComponent\(`([^`]+)`\)\)/);
  if (m) {
    let decoded = "";
    try { decoded = decodeURIComponent(m[1]); } catch { decoded = m[1]; }
    const inner =
      decoded.match(/fn%28%22([0-9A-Fa-f]+)%22%29/) ||
      decoded.match(/fn\("([0-9A-Fa-f]{20,})"\)/) ||
      decoded.match(/window\.jsToken\s*=\s*["']?([0-9A-Fa-f]{20,})/);
    if (inner) return { token: inner[1], marker: "eval(decodeURIComponent)" };
  }

  // 4) account form: window.jsToken = "<HEX>"
  m = html.match(/window\.jsToken\s*=\s*["']([0-9A-Fa-f]+)["']/);
  if (m) return { token: m[1], marker: "window.jsToken" };

  return { token: null, marker: null };
}

// dp-logid on the share path is a random client request id, not something to
// scrape. 18 digits, matching what reference clients emit.
function randomLogid() {
  let s = "";
  for (let i = 0; i < 18; i++) s += Math.floor(Math.random() * 10);
  return s.replace(/^0/, "1");
}

function baseHeaders(ndus, referer) {
  const h = {
    "User-Agent": DESKTOP_UA,
    "Accept": "application/json, text/plain, */*",
    "Referer": referer || API_BASE + "/",
    "Origin": API_BASE,
  };
  if (ndus) h["Cookie"] = `lang=en; ndus=${ndus}`;
  return h;
}

// Step 1: fetch the share page and scrape jsToken. Works anonymously for the
// page fetch itself; the API call downstream is what needs the cookie.
async function fetchSharePage({ surl, ndus }) {
  const url = `${API_BASE}/sharing/link?surl=${encodeURIComponent(surl)}`;
  const res = await fetch(url, {
    headers: { ...baseHeaders(ndus, url), "Accept": "text/html,*/*" },
    redirect: "follow",
  });
  const html = await res.text();
  const js = scrapeJsToken(html);
  return { html, htmlLen: html.length, jsToken: js.token, jsMarker: js.marker, status: res.status, pageUrl: url };
}

// Step 2: list the files in the share and read each dlink.
async function shareList({ shorturl, jsToken, ndus, referer }) {
  const logid = randomLogid();
  const qs = new URLSearchParams({
    app_id: APP_ID, web: "1", channel: "dubox", clienttype: "0",
    jsToken, "dp-logid": logid,
    page: "1", num: "20", by: "name", order: "asc",
    site_referer: referer, shorturl, root: "1",
  });
  const url = `${API_BASE}/share/list?${qs}`;
  const res = await fetch(url, {
    headers: { ...baseHeaders(ndus, referer), "X-Requested-With": "XMLHttpRequest" },
  });
  let data;
  try { data = await res.json(); } catch { data = { errno: -1, _http: res.status }; }
  return data;
}

// Step 3: turn a dlink (a redirector) into the real signed CDN url via one
// manual-redirect hop. The CDN link is bound to this cookie + UA.
async function resolveDlink({ dlink, ndus, referer }) {
  const res = await fetch(dlink, {
    method: "GET",
    headers: baseHeaders(ndus, referer),
    redirect: "manual",
  });
  const loc = res.headers.get("location");
  return loc || dlink; // if no redirect, the dlink itself may be terminal
}

// Full resolve. Returns { file, cdnUrl, jsMarker }.
export async function resolve({ url, ndus, wantCdn = true }) {
  if (!hostAllowed(url)) throw new ResolveError("bad_host", "Not a recognized TeraBox share host.");
  const { surl, shorturl } = extractSurl(url);

  const page = await fetchSharePage({ surl, ndus });
  if (!page.jsToken) throw new ResolveError("no_jstoken", "Could not scrape jsToken — TeraBox likely changed the page markup.");

  const list = await shareList({ shorturl, jsToken: page.jsToken, ndus, referer: page.pageUrl });
  // TeraBox reports failures under either `errno` or `code`; success is errno 0.
  const status = list.errno ?? list.code ?? (Array.isArray(list.list) ? 0 : -1);
  const err = errnoToError(status);
  if (err) throw err;

  const files = (list.list || []).filter((f) => f.isdir !== "1" && f.isdir !== 1);
  if (!files.length) throw new ResolveError("no_files", "Share has no direct files at root (folder drill-down not done in the spike).");

  const f = files[0];
  const file = {
    name: f.server_filename,
    size: Number(f.size),
    fs_id: String(f.fs_id),
    md5: f.md5 || null,
    dlink: f.dlink || null,
  };
  let cdnUrl = null;
  if (wantCdn && file.dlink) cdnUrl = await resolveDlink({ dlink: file.dlink, ndus, referer: page.pageUrl });

  return { file, cdnUrl, jsMarker: page.jsMarker, count: files.length };
}

export { fetchSharePage, shareList, resolveDlink };
