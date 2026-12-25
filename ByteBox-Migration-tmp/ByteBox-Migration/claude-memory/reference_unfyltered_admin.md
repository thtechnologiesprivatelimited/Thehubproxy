---
name: reference-unfyltered-admin
description: Unfyltered founder/admin panel — URL, login (X-Internal-Token), repo, deploy, modules
metadata:
  node_type: memory
  type: reference
  originSessionId: 68952516-23ff-43a9-9000-73ed92bccc7a
---

Unfyltered's founder "mission control" is a separate Vite/React 19 SPA (repo `~/Development/unfyltered-admin`), **LIVE at https://admin.unfyltered.com** (static SPA behind Cloudflare; verified 200 on 2026-06-21). Deploy = `npm run build` then `rsync -avz --delete dist/ <webbox>:/var/www/unfyltered-admin/` (serve index.html as SPA fallback).

**Login = paste the X-Internal-Token on the login screen**, validated via `GET /internal/ping`. That token IS the API's `INTERNAL_API_TOKEN` (env in `/srv/unfyltered/.env`, `adm_` prefix) which gates ALL `/internal/*` admin routes (config.go `INTERNAL_API_TOKEN`; router.go ~227 "founder/admin surface — static token, CORS allows localhost:5173 + admin.unfyltered.com"). **Token value NOT stored here (secret) — read it from prod `/srv/unfyltered/.env`.** Rotate on leak = edit that env line + `docker compose up -d --force-recreate api worker`, then re-login with the new token. "Remember on this device" persists it to localStorage.

Calls API base `https://api.unfyltered.com`. Modules: `/dashboard` (stats + 30d charts), `/users` (+ detail/actions incl. SoftDeleteUser), `/moderation` (verifications/reports/photos), `/events` (CRUD+publish+attendees), `/content` (QOTD + prompt catalog), `/notifications` (segmented broadcasts), `/payments` (Razorpay/subscribers/RevenueCat), `/grievances` (SLA inbox), `/funnel`, `/calls`, `/settings` (live flags incl. `meta_tracking_enabled` + synthetic-population/demo control). See [[project-unfyltered]], [[reference-unfyltered-backend-deploy]], [[reference-unfyltered-razorpay]].
