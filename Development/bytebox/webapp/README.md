# bytebox-webapp

The ByteBox web app: cloud storage in a browser, backed by the same Go API the
Android app uses. Chat, channels, stories and the marketplace are deliberately
out of scope. Scope and rationale live in [`docs/WEB_APP_PLAN.md`](../docs/WEB_APP_PLAN.md).

## Running it locally

```bash
cd webapp
npm install
cp .env.example .env.local   # then fill VITE_DEV_R2_TARGET
npm run dev                  # http://localhost:5175
```

It talks to **production** (`api.byteboxapp.com`) by default. Sign in with a real
ByteBox account.

### Why there is a dev proxy

`vite.config.ts` proxies two paths, and both exist to avoid changing production
config just to develop:

- **`/v1` → the API.** The browser only ever makes same-origin requests, so no
  CORS preflight happens and `ALLOWED_ORIGINS` on the box never has to learn
  about `localhost`. In a real deployment you set `VITE_API_BASE` instead and the
  proxy goes unused, at which point the web origin **does** need adding to
  `ALLOWED_ORIGINS`.
- **`/r2` → the R2 bucket.** Uploads are presigned PUTs straight to Cloudflare R2,
  and the bucket has no CORS policy (the Android app is not subject to CORS, so
  it never needed one). The proxy forwards with the `Host` header rewritten to
  the real R2 host, which is what the SigV4 signature covers, so the presigned
  URL stays valid. **Before this ships, the bucket needs a real CORS rule.**

## How it fits the API

- **Auth**: phone OTP through the MSG91 widget (`/v1/auth/msg91/verify`) or email
  and password. Access token in memory, refresh token rotated on every use.
- **Upload**: SHA-256 the file in a worker, `/v1/uploads/presign`, PUT to R2,
  `/v1/uploads/commit`. Content the server already has is linked instantly with
  no transfer. Single PUT, so an interrupted upload restarts.
- **Download and preview**: `?resolve=1` returns a presigned R2 URL, because a
  browser cannot put a bearer token on an `<img>`, a `<video>` or a navigation.

## Layout

```
src/
  lib/        api client, tokens, session, sha256, formatting
  workers/    hashing worker
  components/ shared primitives
  app/        the signed-in shell
  features/   auth · files · upload · preview · search · shared · storage
              trash · notifications · settings · dashboard
```

## Deploying

Live at **https://byteboxapp.com/userprofile/**.

```bash
cd webapp
npm run build
rsync -az --delete dist/ root@<box>:/srv/bytebox/userprofile/
```

Caddy serves it from a `handle_path /userprofile/*` block in
`/etc/caddy/sites/bytebox.caddy`, mirroring `/admin`: the prefix is stripped
before the file lookup and an inner `try_files` gives the SPA its routing
fallback. Hashed assets get a one-year immutable cache header; `index.html` is
`cf-cache-status: DYNAMIC`, so a redeploy is picked up straight away.

Mounting on a path rather than a subdomain means the browser origin is
`https://byteboxapp.com`, which is **already** in the API's `ALLOWED_ORIGINS`.
No backend config change was needed.

## Known limits, on purpose

These are API and infrastructure limits, surfaced honestly rather than papered
over:

- Search returns at most 200 rows and cannot paginate. The UI says so when it
  hits the cap.
- Folder listings are unpaginated, so a very large folder is one big response.
- Nothing records per-file views or downloads, so there is no activity feed.
- Uploads cannot resume: the PUT is a single request, because R2 multipart is
  not wired up on the API.

## Object storage CORS

The `bytebox-media` R2 bucket carries a CORS policy so the browser can PUT
straight to it. Without one, uploads are capped at the 100 MB Cloudflare allows
through the proxied `/v1/uploads/direct` fallback.

```
AllowedOrigins  https://byteboxapp.com, https://www.byteboxapp.com
AllowedMethods  GET, PUT, HEAD
AllowedHeaders  content-type          # the only non-safelisted header we send
ExposeHeaders   ETag
MaxAgeSeconds   3600
```

Deliberately narrow: just the two hostnames Caddy serves the app on. Any other
origin gets a 403 with no CORS headers. Note that R2 omits CORS headers from
error responses, so a failed request always surfaces in the browser as a generic
`TypeError: Failed to fetch` rather than its real status — worth remembering when
debugging an upload.

Apply or inspect it with boto3 on the box, reading credentials from
`/srv/bytebox/.env` (`put_bucket_cors` / `get_bucket_cors`).

## Still to do

1. Move the refresh token out of `localStorage` into an HttpOnly cookie.
   `src/lib/tokens.ts` is the only file that needs to change, by design.
