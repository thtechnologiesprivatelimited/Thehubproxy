# ByteBox Web — the app funnel

`bytebox-web` is **not** a web file-manager. It is the funnel into the ByteBox
mobile app. Three jobs:

1. **App-intro landing** (`/`) — hero, app-screen phone mockups, features, pricing,
   and a direct **"Download APK for Android"** button (+ iOS/App Store).
2. **Public share page** (`/s/:token`) — the most important surface. For videos it
   **autoplays a short muted teaser (`preview_seconds`, default 5s) then gates** with
   a "keep watching in the app" wall (TeraBox model); previews other files with
   metadata. Either way it **redirects the visitor into the app** via deep link, with
   a store/APK fallback. This is the growth loop. `src/components/VideoPreview.tsx`
   plays `preview_url` from the API (real R2 teaser once transcode lands) and falls
   back to `public/sample-preview.mp4` until then.
3. **Download page** (`/download`) — APK + store buttons and sideload steps.

Stack: Vite · React 19 + TS · Tailwind v4 · TanStack Query · React Router · lucide.
Dark-first tokens in `src/index.css`.

## Deep-link / redirect contract

`src/lib/platform.ts` → `openInApp(token)`:
- **Android:** `intent://share/<token>#Intent;scheme=bytebox;package=app.bytebox.bytebox_app;S.browser_fallback_url=<APK>;end`
- **iOS:** `bytebox://share/<token>` then App Store fallback
- **Desktop:** routes to `/download`

The Flutter app must register the `bytebox://` scheme + Android App Links and route
`share/<token>` to the share screen (Phase 4 mobile work).

## Dev

```bash
npm install
cp .env.example .env          # set VITE_API_BASE + VITE_APK_URL
npm run dev                   # http://localhost:5173
```

The API must be running (`bytebox-api`) with `ALLOWED_ORIGINS` including
`http://localhost:5173`. Public share view: `GET /v1/shares/:token` (no auth).

## Hosting the APK

`VITE_APK_URL` points at the built release APK (host on the box under
`/downloads/` or on R2). Until a build is uploaded, the download button 404s.
