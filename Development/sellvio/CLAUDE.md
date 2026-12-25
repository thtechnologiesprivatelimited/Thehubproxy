# Sellvio — Project Instructions

## IMPORTANT: Read This First

Before starting ANY task related to Sellvio, read **`Implementation-Plan.md`** (repo root) — technical architecture, 360+ integrations strategy, event-driven inventory sync, phase completion criteria, and the full feature roadmap. Do not assume — check the plan. Note: the plan's timeline/phases describe the original roadmap; the **Current State** section below is the source of truth for what actually exists.

## Project: Sellvio

- **Brand:** Sellvio
- **Tagline:** "The smarter way to sell online"
- **What it is:** Multichannel OMS SaaS — manages Amazon, Flipkart, Meesho, Shopify, WooCommerce, ONDC from one dashboard
- **Target:** Indian sellers doing 100-5,000 orders/month who can't afford Unicommerce
- **Positioning:** Simpler, modern, 2-3x cheaper than Unicommerce + features they don't have (ONDC, free tier, mobile-first, COD fraud/NDR tooling)
- **Pricing:** Free (200 orders) → ₹999 → ₹2,499 → ₹4,999 → Enterprise
- **Founder:** Solo developer building everything (code + design)
- **Budget:** All free tiers for tools/hosting; costs must be funded by revenue
- **Status:** BUILT — full MVP + most Phase 1B/2 features implemented, post security/performance audit. Pre-launch (no public users yet)

## Current State (What Actually Exists)

### Repo layout (Turborepo + pnpm workspaces)

- `apps/web` — Next.js 16 (App Router) seller dashboard + marketing pages + admin panel
- `apps/api` — Hono backend (Node runtime via `@hono/node-server`, NOT Cloudflare Workers) exposing tRPC
- `packages/db` — Drizzle schema + migrations (20 schema files)
- `packages/shared` — shared types/constants/utils
- `packages/ui`, `packages/eslint-config`, `packages/typescript-config` — shared tooling

### API modules (`apps/api/src/modules/`)

admin, audit, auth, barcodes, billing, bulk, channels, cod, csv, features (feature flags), inventory, invoices, notifications, orders, payments, products, purchase-orders, returns, shipping, sync, team, warehouses

### Integrations built (`apps/api/src/integrations/`)

Shopify, Amazon (SP-API), Flipkart, Meesho, ONDC (Beckn), Shiprocket, Razorpay, Tally, WooCommerce, WhatsApp — all via the `_base/` adapter interfaces. Connector resilience already built: auto-retry with exponential backoff, auto token refresh (Amazon hourly, Flipkart daily), `sync_logs` audit trail, channel status tracking.

### Web app routes

- `(dashboard)/` — dashboard, orders, products, inventory, channels, shipping, returns, payments, ndr, analytics, purchase-orders, vendors, billing, activity, focus, settings
- `(admin)/admin/` — sellers, pricing, features, announcements, audit, health (internal admin panel; Features page hidden from nav, all flags stay active)
- `(auth)/` — login, register, forgot-password
- `(marketing)/` — public pages

### Deployment (differs from original plan)

- **API:** Node process on **Railway** (`railway.json`, Nixpacks) or **Render** (`render.yaml`, Singapore, free plan, port 8787) — NOT Cloudflare Workers
- **Web:** Vercel (`vercel.json`, `pnpm --filter web build`)
- API env vars: `DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `ALLOWED_ORIGINS`, `FRONTEND_URL`, `ENCRYPTION_KEY`
- Health check: `/health`

### Local development

```
pnpm dev          # all apps via Turborepo
# web: localhost:3000, api: localhost:8787
```

## Tech Stack (As Built)

- Monorepo: Turborepo + pnpm
- Frontend: Next.js 16 (App Router) + React 19 + shadcn-style components + Tailwind v4 + TanStack Query
- Backend: Hono on Node (`@hono/node-server`) — plan said Cloudflare Workers; actual deploy is Railway/Render
- API: tRPC v11 (end-to-end type safety)
- Database: Neon PostgreSQL + Drizzle ORM
- Auth: Better Auth (multi-tenant)
- Cache/rate limiting: Upstash Redis + `@upstash/ratelimit`
- Jobs: Inngest (event-driven)
- Monitoring: Sentry (both apps)
- Payments: Razorpay
- Shipping: Shiprocket (25+ couriers in 1 integration)
- Validation: Zod v4

## Known Gotchas

- **tRPC response shape:** POST mutations and GET queries must NOT use a `{json:{}}` wrapper — this was removed across the entire app in recent fixes. Response parsing may need a `.json` fallback in places. Match the existing client call patterns in `apps/web` exactly when adding new tRPC calls.
- **Build order matters:** API build requires `@repo/db` and `@repo/shared` built first (see railway.json/render.yaml build commands).
- The Implementation Plan's month-by-month timeline is historical; features listed as "add on demand" (barcodes, purchase orders, bulk ops, team roles, warehouses, Tally, WooCommerce, WhatsApp) are already built.

## Key Decisions Made

1. **Not ONDC-first** — multichannel OMS is the core product. ONDC is the differentiator, not the main acquisition channel
2. **Sellers come for Amazon/Flipkart/Shopify management** — they discover ONDC as a bonus
3. **Free tier is the hook** — Unicommerce has no free plan (min ₹600/mo)
4. **Built-in basic accounting/CRM** from order data — don't build full Tally/Zoho replacement, integrate with them instead
5. **Adapter pattern** for integrations — each new marketplace is 1-3 weeks using the same interface
6. **Modular monolith** — single deployable, modules with clear boundaries, extract services only when scale demands
7. **All feature flags stay active** — the admin Features page exists but is hidden from nav; feature gating is strategy-documented in Implementation-Plan.md but nothing is gated off

## Remaining Work (Toward Launch)

- Smart connector recovery extras: circuit breaker, health-check cron, missed-order catch-up poll, auto-reconnect notify, sync status indicator UI (see Implementation-Plan.md §11B)
- End-to-end launch checklist in Implementation-Plan.md §12 (Shopify dev store flow, Amazon sandbox, ONDC staging log validation, Razorpay test mode, PWA install)
- Domain, landing/pricing content, Shopify App Store submission, Play Store TWA

## UI/UX Design Rules (MUST Follow When Building Any Screen)

### Spacing (8px Grid)
- All spacing values: **8, 16, 24, 32, 48, 64** (multiples of 8, use 4px only for icon-to-text gaps)
- Inside padding ≤ outside gap (card padding 16px → gap between cards ≥ 16px)
- Headers must be closer to their content than to the content above

### Typography
- Max **4 font sizes** per page: heading (16-20px), body (13-14px), secondary (11-12px), label (10px)
- Hierarchy through **color, not size**: primary #111827, secondary #6b7280, tertiary #9ca3af
- Line height: **1.5x** for body, **1.2x** for headings
- Mobile input font **≥ 16px** (prevents iOS auto-zoom)
- Font weights: 400-500 body, 600-700 emphasis. Never below 400

### Color
- **60-30-10 rule**: 60% background, 30% secondary surfaces, 10% accent (#4f46e5)
- Semantic colors are sacred: **red** = danger/error, **green** = success, **yellow** = warning, **blue** = info
- Text contrast minimum **4.5:1** (check at webaim.org/resources/contrastchecker)
- Dark mode: use **#09090b or #121212**, never pure #000000. Desaturate all colors

### Components
- **One primary action** per section (solid accent button). Others are outline/ghost
- Touch targets **≥ 44×44px** on mobile
- Show table row actions **on hover** (desktop), always visible (mobile)
- Buttons: min height 36px desktop, 44px mobile. Horizontal padding 16-24px
- Border radius: 6px (small), 8px (medium), 12px (large)
- Borders: 1px #e5e7eb (light mode), 1px #2a2a2e (dark mode). Minimal use
- Animation: **300ms ease** default, 150ms for hover states

### Patterns
- Design **all 5 states**: ideal, empty, loading (skeleton), error (retry), partial
- **Progressive disclosure**: hide complexity behind tabs, accordions, "Show more"
- **Toasts** for confirmations (auto-dismiss 3-5s). Never block with alert dialogs
- **F-pattern**: most important content top-left, secondary top-right, details below
- Above the fold = **action items only**. Analytics/reports go in dedicated pages

### Psychology
- **Hick's Law**: max 4-5 choices per decision point. More = slower
- **Jakob's Law**: sidebar left, search top, settings gear, profile top-right. Don't innovate on navigation
- **Miller's Law**: chunk info into groups of 5-9. Don't show 20 ungrouped items
- **Fitts's Law**: important buttons must be large and close to where user already is

### Expert Tips (From Refactoring UI, Laws of UX, Rauno Freiberg)
- Use `font-variant-numeric: tabular-nums` on ALL numbers (prices, stats, counters, timers) — prevents layout shift
- Button padding ratio **1:2** (vertical:horizontal). If vertical is 8px, horizontal must be 16px
- Never use pure #000 or #FFF. Use near-black (#111827) and near-white (#f9fafb)
- Add **4px left accent border** on active sidebar items for polish
- Use **layered shadows** (stack 3-5 layers with doubling offsets) instead of single box-shadow
- Shadow blur = **2x vertical offset** (e.g., `0 4px 8px`). Always vertical offset, never horizontal
- Nested border-radius: inner = outer - gap (card radius 12px with 8px padding → inner radius 4px)
- **Disable buttons after click** — show spinner, prevent double-submit. Critical for order processing
- Keep all animations **under 200ms**. Frequent actions (menu open, list add) = skip animation entirely
- Position feedback **next to the trigger** (inline checkmark, not toast in corner)
- On colored backgrounds, **never use grey text** — use a hue-matched desaturated color
- Start designs in **greyscale first** — add accent color only for interactive elements
- Replace borders with **spacing or background color differences** where possible
- Letter-spacing: **+0.05em for ALL CAPS labels**, **-0.01em for large bold headings**
- Line length: **60-80 characters** (roughly 20-35em). Critical for modals and settings pages

### Quick Reference
```
Spacing:      8, 16, 24, 32, 48, 64
Font sizes:   10, 12, 13, 16-20 (max 4 per page)
Font color:   #111827 (primary), #6b7280 (secondary), #9ca3af (tertiary)
Accent:       #4f46e5 (use sparingly — 10% of screen)
Border:       1px #e5e7eb (light), 1px #2a2a2e (dark)
Radius:       6px / 8px / 12px
Shadow:       layered (0 1px 1px, 0 2px 2px, 0 4px 4px)
Animation:    150ms ease (hover), 200ms ease (modals)
Touch:        44×44px minimum mobile
Line height:  1.5 body, 1.2 heading
Numbers:      font-variant-numeric: tabular-nums
Button ratio: padding vertical:horizontal = 1:2
Per page:     max 4 font sizes, 5-9 metrics, 1 primary CTA
Response:     < 400ms (Doherty Threshold)
```
