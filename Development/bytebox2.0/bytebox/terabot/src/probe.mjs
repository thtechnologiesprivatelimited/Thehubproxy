// Phase 0 probe — validate the resolver against the live TeraBox endpoints.
//
//   node src/probe.mjs "<share url>"          # anonymous inspection (no cookie)
//   NDUS="<ndus value>" node src/probe.mjs "<share url>"   # full resolve
//
// Anonymous mode proves the scrape logic against the real 2026 page and shows
// the gating error. Providing NDUS proves the full link-in -> CDN-url-out path.

import { extractSurl, hostAllowed, fetchSharePage, shareList, resolve } from "./resolve.mjs";

const url = process.argv[2] || "https://terasharelink.com/s/17wBMhju5L-QOWro3SCCAeg";
const ndus = process.env.NDUS || null;

const line = (k, v) => console.log(`  ${k.padEnd(14)} ${v}`);
const hr = (t) => console.log(`\n\x1b[1m${t}\x1b[0m`);

console.log(`\x1b[1mTeraBox resolver probe\x1b[0m  ${ndus ? "(authenticated)" : "(anonymous — no ndus)"}`);
console.log(`input: ${url}\n`);

hr("1 · host + surl");
line("host allowed", hostAllowed(url));
try {
  const { token, surl, shorturl } = extractSurl(url);
  line("token", token);
  line("surl", surl + "   (leading 1 stripped)");
  line("shorturl", shorturl + "   (for the API)");
} catch (e) { console.error("  extract failed:", e.message); process.exit(1); }

const { surl } = extractSurl(url);

hr("2 · share page + jsToken scrape");
let page;
try {
  page = await fetchSharePage({ surl, ndus });
  line("http", page.status);
  line("html bytes", page.htmlLen);
  line("jsToken", page.jsToken ? page.jsToken.slice(0, 12) + "…  ✓" : "NOT FOUND ✗");
  line("marker", page.jsMarker || "—");
} catch (e) { console.error("  page fetch failed:", e.message); }

hr("3 · share/list call");
if (page?.jsToken) {
  const { shorturl } = extractSurl(url);
  try {
    const data = await shareList({ shorturl, jsToken: page.jsToken, ndus, referer: page.pageUrl });
    line("errno/code", `${data.errno ?? data.code}   ${data.errmsg ? "(" + data.errmsg + ")" : ""}`);
    if (Array.isArray(data.list)) {
      line("files", data.list.length);
      data.list.slice(0, 3).forEach((f, i) =>
        line(`  [${i}]`, `${f.server_filename}  ${(Number(f.size) / 1048576).toFixed(1)}MB  md5=${f.md5 || "—"}  dlink=${f.dlink ? "yes" : "no"}`));
    } else {
      console.log("  (no list — gated. This is expected without a valid ndus in 2026.)");
    }
  } catch (e) { console.error("  share/list failed:", e.message); }
} else {
  console.log("  skipped (no jsToken).");
}

if (ndus) {
  hr("4 · full resolve -> CDN url");
  try {
    const r = await resolve({ url, ndus });
    line("name", r.file.name);
    line("size", (r.file.size / 1048576).toFixed(1) + " MB");
    line("md5", r.file.md5 || "—");
    line("cdn url", r.cdnUrl ? r.cdnUrl.slice(0, 90) + "…" : "— (no dlink resolved)");
    console.log("\n\x1b[32m  ✓ END-TO-END OK — this CDN url is streamable into R2.\x1b[0m");
  } catch (e) {
    console.error(`\n\x1b[31m  ✗ ${e.code || "error"}: ${e.message}\x1b[0m`);
  }
} else {
  hr("4 · full resolve");
  console.log("  skipped — set NDUS=<cookie> to prove the CDN-url step.");
  console.log("  Get ndus: log into terabox.com in a browser, DevTools → Application →");
  console.log("  Cookies → copy the 'ndus' value (a free account is enough).");
}
console.log();
