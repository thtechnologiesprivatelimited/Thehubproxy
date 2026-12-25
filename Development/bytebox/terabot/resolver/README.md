# TeraBox resolver (Cloudflare Worker)

Turns a TeraBox share URL into a signed CDN URL + metadata. Holds the `ndus`
cookie pool server-side so the ByteBox worker stays credential-free and requests
exit from Cloudflare IPs (not your datacenter IP, which TeraBox rate-limits).

Wraps the same `resolve()` (`../src/resolve.mjs`) proven by the local probe, so
what the probe validates is what runs in production.

## API

```
GET /?mode=resolve&url=<share url>
  200 { ok:true,  name, size, fs_id, md5, cdn_url }
  200 { ok:false, error:"verify_required" | "region_locked" | "no_files" | … }
  401 { ok:false, error:"unauthorized" }        # when RESOLVER_SECRET is set
```

Send `X-Resolver-Token: <RESOLVER_SECRET>` on every request (the ByteBox worker
does this via `TERABOX_RESOLVER_SECRET`).

## Deploy

```bash
npm i -g wrangler            # if needed
wrangler secret put NDUS_POOL       # newline/comma-separated ndus from free accounts
wrangler secret put RESOLVER_SECRET # shared with the ByteBox worker
wrangler deploy
wrangler tail                       # watch live
```

Then point the backend at it: `TERABOX_RESOLVER_URL=https://bytebox-terabox-resolver.<subdomain>.workers.dev`.

## Keep it alive

- **Rotate the pool.** A single `ndus` gets rate-limited/banned; keep several
  free-account cookies in `NDUS_POOL`. The Worker shuffles and fails over across
  them, retrying the next cookie only on `verify_required`/`jstoken_expired`.
- **Re-verify the scrape every few months.** `jsToken` markers change; `src/resolve.mjs`
  already handles the plain, decoded, `eval(decodeURIComponent(...))`, and
  `window.jsToken` forms — add new ones there if `no_jstoken` starts appearing.

## Test (no network)

```bash
node --test ../resolver/worker.test.mjs   # auth / validation / no-cookie branches
```
