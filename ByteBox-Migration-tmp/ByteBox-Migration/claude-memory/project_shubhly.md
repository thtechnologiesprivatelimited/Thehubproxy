---
name: Shubhly — hyperlocal services for Jabalpur (formerly Sevana)
description: Premium home & vehicle services Next.js 15 monorepo at ~/Development/sevana (dir kept; brand renamed); Heritage Teal + Saffron + Fraunces wordmark; live photo-verified service tracker is the hero feature; production at https://shubhly.in
type: project
originSessionId: 568b32e8-40b5-4dc0-8229-03f211bf0f52
---
Hyperlocal home + vehicle services platform for Jabalpur (later other Tier-2 cities). Built off a Claude Design HTML/JS prototype handed off in `~/Development/sevana/design-source/urban/` and audited in `~/Development/sevana/DESIGN_AUDIT.md`.

## Stack
- Next.js 15 App Router · TypeScript strict · Tailwind 3 · shadcn/ui
- Drizzle ORM + Postgres 16 · Redis 7 · Soketi (Pusher-compatible WS)
- Auth.js v5 phone OTP via MSG91 widget (LIVE in prod since 2026-05-11) · UPI deep-link + WhatsApp screenshot reconciliation
- **CORRECTION 2026-05-17:** Razorpay IS now wired in code — `payment_method` enum has `'razorpay'`, `bookings` has `razorpay_order_id/razorpay_payment_id/payment_verified_at`, `src/lib/payment/razorpay.ts` + `/api/payments/razorpay/verify` exist. Whether it's the prod-live default vs. UPI+WhatsApp not re-confirmed — verify before asserting. otp.ts also supports REST mode (not only widget).
- Hetzner Object Storage for uploads (configured but not wired) · Sentry (pending DSN) · self-hosted Plausible (pending)

## Brand (renamed Sevana → Shubhly 2026-05-11)
- **Shubhly** — Sanskrit `shubh` (auspicious) + `-ly` modern tech suffix
- **Primary tagline:** *"Har kaam, shubh."* (every job, auspicious)
- **Brand line (footer / bios):** *"Aapke ghar ka shubh saathi."*
- **English tagline:** "Home services, blessed."
- Palette: Heritage Teal `#0F4C5C` + Saffron `#FF9933`
- **Logo:** text-only Fraunces 900 wordmark — *Shubh* (teal-900) + *ly* (saffron-600) + *.* (saffron). Implementation: `src/components/brand/shubhly-mark.tsx`. No icon; no diya glyph; pure typography.
- Display: Plus Jakarta Sans (500/600/700/800) · Body: Manrope (400/500/600/700) · **Brand: Fraunces (700/900)** for wordmark only
- Single design breakpoint: **900 px** (`desk:` in Tailwind). Mobile app < 900 px, full desktop website ≥ 900 px — same routes, same data.
- **Legal entity name is still "Sevana Services Pvt. Ltd."** in `COMPANY.legalName` — invoices use legal name; UI uses brand. MCA name-change (Form INC-24) is post-launch hygiene.
- **The directory is still `~/Development/sevana/` and the GitHub repo is still `netsphereofficial-jpg/sevana`** — only the brand inside changed. Renaming GitHub repo would break GHCR image refs; the image name `ghcr.io/netsphereofficial-jpg/sevana:latest` works fine.

## Domain
- **Primary:** `shubhly.in` (BigRock, ~₹549 first / ~₹899 renew). On Cloudflare since 2026-05-11.
- **Redirect:** `shubhly.com` (Cloudflare Registrar, ~₹770/yr flat). 301 → `shubhly.in` via Caddy.
- DNS records via Cloudflare → `@`, `www`, `plausible` proxied; `ws`, `cdn` DNS-only.
- Both `.com` + `.in` zones use Cloudflare NS `ethan.ns.cloudflare.com` + `val.ns.cloudflare.com`.

## Hero feature
Live photo-verified service tracker (`src/components/tracker/checklist-tracker.tsx`). Vertical 11–12-stage timeline with three states (future / current-pulsing / done), photo-flash overlays on `requiresPhoto` stages, confetti on completion, real-time stage transitions over Soketi.

The desktop hero now shows a **3-phone mockup** (`src/components/home/hero-mobile-mockup.tsx`) — center phone forward + left/right tilted at ±9°, with floating overlay chips: "Live photo tracker", "60-second booking", "Pay via UPI". All hand-crafted divs/SVG (no screenshot file).

## Currency / locale
- Money stored in **paise** (₹1 = 100 paise) — `formatINR(paise)` everywhere.
- Indian comma grouping: 1,49,999 not 149,999.
- Dates IST; seed anchor 2026-05-10.
- Pincode allowlist: 482001–482006, 482008, 482011, 482020, 482021.
- Office: 108, Mohit Chamber, Wright Town, Jabalpur 482002. Phones +91 83492 27625 (primary, WhatsApp) / +91 83493 37265 (alt).

## Pricing rules
- Online payment discount: flat ₹50 (`ONLINE_DISCOUNT_PAISE = 5000`).
- Auto-applied default coupon: **JBP100** (₹100 off above ₹599).
- All prices include 18% GST (extracted, not added, on the bill summary).
- Vehicle upcharge: Sedan +₹50, SUV +₹100; bike Cruiser +₹60, Sports +₹30.
- **Tier amounts are stable** in the payment-step UI — UPI tier always shows the online total, cash tier always shows the cash total, regardless of which is currently selected. Bug fixed 2026-05-11.

## Booking flow steps
- Vehicle: Address → Vehicle → Add-ons → Slot → Pro → Auth* → Payment → Confirm (8)
- Home/Office: Address → Slot → Pro → Auth* → Payment → Confirm (5–6)
- (* if signed-out)
- State persisted via Zustand to localStorage as `shubhly-booking-draft`.
- Hourly slots 8 AM–9 PM (13 slots); each slot shows projected completion time (start + pkg.durationMinutes).
- **Auth uses MSG91 hosted widget in headless mode** — `window.sendOtp` / `window.verifyOtp` from browser, then server re-verifies access-token via MSG91_AUTH_KEY.

## Payment flow (UPI QR + WhatsApp, no Razorpay yet)
- UPI VPA: `8349337625@hdfc` (Shubhly merchant). QR at `/payment/sevana-upi-qr.png`.
- Booking ref: `SBH<5digit>` for new bookings (was `SVN`; validation accepts both for legacy).
- Flow: customer taps "Pay ₹X via UPI" → `upi://pay?...` deep link → pays → taps "I have paid · share on WhatsApp" → wa.me link to `+91 83492 27625` with pre-filled message including ref + amount → `iHavePaid` flips true → bottom CTA enables.
- Ops checks HDFC NetBanking statement against UTRs daily; marks bookings paid in `/admin/bookings`.
- **Razorpay/Cashfree path** is documented in PRODUCTION-SERVICES.md but not wired. Move when GMV justifies the 2% fee.

## Production OTP (MSG91 widget mode — LIVE)
- Widget ID: `36656b6d3552313039373432`
- Token Auth: `515542THY0A44G6a01e6b6P1`
- AUTH_KEY: `515542AeKOWkV16a01e7baP1` (server-only, in /srv/shubhly/.env)
- Box IPs whitelisted in MSG91 Settings → Authkey.
- Customer SMS → no MSG91_TEMPLATE_ID needed in widget mode (template is configured in MSG91 dashboard).
- `MOCK_OTP=false`, `NEXT_PUBLIC_OTP_IS_MOCK=false` in prod.
- Mock fallback still works in dev — set `MOCK_OTP=true` → enter `1234`.
- Webhook stub at `/api/msg91/webhook` (accepts events, logs, returns 200; no business logic).
- DLT registration on `vilpower.in` for custom sender ID `SHUBHLY` is **pending** — until then, SMS comes from MSG91's default sender.

## Observability (structured JSON logs to stdout)
- Single source: `src/lib/logger.ts` — every log is one JSON line on stdout.
- Sensitive data redaction (automatic): `otp`, `accessToken`, `authkey`, `paymentRefUtr`, `phone` (last 4 only).
- Request-level: middleware logs every non-asset request with reqId, method, path, ip, country.
- Business events: `auth.otp.send/.done`, `auth.otp.verify/.done`, `booking.create/.done`, `booking.list`, `msg91.webhook`, `boot`, `boot.ensureCatalog`.
- Correlate across lines via `x-request-id` header (8-char hex).
- See `LOGGING.md` for grep+jq query recipes.

## Why: chat-validated decisions
- Single responsive entry — designer/user picked Option A in chat (one file, viewport switch). Don't split marketing site from app.
- Live tracker is the differentiator — over-invest there.
- Auth gate is mid-flow (between Pro and Payment), not at start. User wanted browsing without signup pressure.
- UPI + WhatsApp manual reconciliation is the *interim* — keep until Razorpay clears, don't engineer fancy fallbacks.

## How to apply (do this, not that)
- When adding new services: add to `src/lib/data/services.ts` + matching seed entry. Don't create new icon-tile kinds — pick from existing 7 (`car|bike|home|kitchen|bath|bed|office`).
- When touching tokens: update both `tailwind.config.ts` AND `src/app/globals.css` `:root`.
- When adding screens: mobile mocks live in `src/components/<area>/`, the app router page is a thin shell.
- Always reference the audit: design wins on conflicts, flag in audit before deviating.
- When adding a new API endpoint: wrap with `const done = logger.event('foo.bar', { reqId, ... })` and call `done({ ok, status, ... })` at every exit. Get logging for free.

## Validation status (last)
- `pnpm lint` ✓ clean · `pnpm typecheck` ✓ clean · `pnpm test` ✓ **74 tests pass** (6 new logger tests added) · `pnpm build` ✓ 46 routes.
- Live verified at https://shubhly.in: home + service grid + booking flow + admin login + UPI deep-link + WhatsApp share + MSG91 OTP send (browser-side).

## Repo + deployment
- GitHub: **`netsphereofficial-jpg/sevana`** (private — keep this URL even after Shubhly rebrand). gh CLI authed as `netsphereofficial-jpg`.
- Deploy target: `netsphere-prod` (91.99.100.173, see `server_hetzner_netsphere.md`).
- CI workflow at `.github/workflows/deploy.yml` — 4 jobs:
  - `ci` (lint/typecheck/test/build) ~2-3 min warm
  - `e2e` (Postgres + Playwright) ~3-4 min — depends on `ci`
  - `build-and-push` (Docker buildx → ghcr.io) ~3-5 min — depends on `ci` (parallel with `e2e`)
  - `deploy` (Coolify webhook) — gated behind `COOLIFY_DEPLOY_ENABLED` repo var, currently **skipped** (we deploy manually via `docker compose pull && up`)
  - Total: ~7-10 min on a typical commit.
- **I have direct SSH + sudo on the box (`ssh root@91.99.100.173`)** — free to push commits AND pull-restart on prod without permission prompts. Standard flow: edit → commit → push → wait for CI → `ssh root@91.99.100.173 'cd /srv/shubhly && docker compose pull app && docker compose up -d app'`.
- **Important pitfalls already hit + fixed (don't reintroduce):**
  - Workflow's test step is just `pnpm test` — never `pnpm test --run` (pnpm consumes `--run` as its own flag and breaks).
  - Dockerfile sets `HUSKY=0` in the deps + builder stages so `pnpm install` doesn't fail on missing `.git`.
  - Don't try to `COPY --from=deps /app/.pnpm-store` — pnpm's store lives outside /app; just copy `node_modules` between stages.
  - `ensureServiceCatalog()` upserts services + packages + checklist_stages + **coupons + professionals** at boot so a fresh DB doesn't FK-fail on first booking.
  - When changing `professionals` schema: column is `rating_x100` (not `rating`) — common direct-SQL mistake.

## Admin console
- 10 sections at `/admin/*`: Dashboard, Live Ops, Bookings, Services, Pros, Customers, Coupons, Reviews, Reports, Settings (+ /admin/login).
- Role-aware: 4 roles in `src/lib/admin/data.ts` (`admin/ops/finance/support`).
- Auth gate: `src/middleware.ts` checks `shubhly_admin_role` cookie. Permissive in dev; set `ADMIN_AUTH_ENFORCE=true` to force the redirect locally. In production it always enforces.
- Login flow uses a server action that sets the cookie (8h session). Real auth (NextAuth magic link or phone OTP) is the obvious next swap; the cookie sniff is the deliberate v1.

## How to apply
- When wiring admin write actions: add Drizzle queries in `src/lib/admin/queries.ts` (doesn't exist yet; create alongside server actions). Use `db.insert(...)` from existing schema; `admin_users` + `admin_audit_log` + `tickets` tables already exist via migration 0000_init.
- When changing the public CTA: use the `<StickyCTA>` component (already portaled to body — never wrap in `<Link>`, pass `href` prop).
- When adding new admin pages: import primitives from `@/components/admin/primitives`. Don't reuse the consumer `@/components/ui/*` — different palette.

## Reference docs (committed in repo root)
- `REBRAND-PLAN.md` — Sevana → Shubhly migration plan (now executed)
- `CONNECT-DOMAINS.md` — Cloudflare + Hetzner + Coolify setup runbook
- `MSG91-OTP-SETUP.md` — widget config field-by-field
- `LOGGING.md` — observability + grep+jq recipes
- `USER-FLOW.md` — end-to-end customer journey
- `DOMAIN-OPTIONS.md` — domain shortlist that led to Shubhly
- `PRODUCTION-SERVICES.md` — MSG91 / Resend / S3 / Sentry / Plausible / Wati setup
- `LAUNCH.md` — go-live checklist
- `DEPLOYMENT.md` — Docker/CI specifics
