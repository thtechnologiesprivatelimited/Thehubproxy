---
name: reference_unfyltered_meta
description: "Unfyltered Meta/Facebook tracking setup — canonical app ID, dataset/pixel ID, ad account, business structure (SCRUM-178)"
metadata: 
  node_type: memory
  type: reference
  originSessionId: a7b2bf96-b45b-4012-895e-ce5cc337f1da
---

Meta Pixel + Conversions API + app-events setup for Unfyltered (Jira [[reference_unfyltered_jira]] SCRUM-178). Built 2026-06-19 via Meta console. Each brand needs its OWN app/dataset (cf. [[reference_stepzsync_meta]]).

**Canonical IDs (use these; ignore the decoys below):**
- **Meta App "Unfyltered" App ID = `949004218170279`** — under business **Netsphere Technologies Pvt. Ltd. (business_id `1664680441194825`)**, use case "app ads". For Flutter `facebook_app_events` SDK.
- **Client Token = `fd94f4a297b342107aec6582af28257e`** — ships in the app binary (Info.plist `FacebookClientToken` / Android `facebook_client_token`); not a secret. App Secret is separate, untouched.
- **`META_PIXEL_ID` = dataset "Unfyltered Web" = `1713093836364588`** — the web pixel + CAPI container. Web `fbq('init',…)` and the Go CAPI sender both target THIS id (→ browser/server dedup). App `949004218170279` is **linked into** this dataset, so web+server+app events unify.
- **`CAPI_ACCESS_TOKEN`** = generated 2026-06-19, scoped to **Unfyltered Web only** ("without Dataset Quality API" → least privilege, no cross-dataset send perm). **SECRET — not stored here**; regenerable at Events Manager → Unfyltered Web → Settings → Conversions API → Generate access token. Starts `EAAXBH…`. Goes in Go API env on netsphere-prod, never committed.

**Ad accounts (under Netsphere Technologies business):**
- Unfyltered ads run from **"Netsphere Technologies – Agency Ad Account" = `818970184580585`** (the "netsphere" acct; had 8 old website-traffic ad sets, reused per decision — couldn't/needn't make a 3rd acct). Dataset is connected to it. Old campaigns untouched.
- "ProDocs CA" ad account `1642363953663904` = different project — DO NOT touch.

**Account facts:** developer/FB login = `sheelasahurealme@gmail.com`; **2FA now enabled** (Meta blocks app creation under a business portfolio without it). Two business portfolios exist: Netsphere Technologies Pvt. Ltd. + ProDocs CA. ProDocs CA Bot app (`1357417552838706`) = other project.

**Decoy datasets to ignore for Unfyltered:** Netsphere Technologies Pixel `922218460706777` (old generic website-traffic), ProDocs CA Pixel `1480609827046728`, Charamshukh Pixel `1625499388785050`, Rasbhari `1985029779070033`.

**DONE 2026-06-19:** Both domains **verified** (DNS TXT via Cloudflare — `unfyltered.com`=`...ey193z5rwt1npkxlv17qdwmyj3fuu1`, `unfyltered.in`=`...s20njley8yas82y8a0c0obvh3nu30a`, both at root `@`). **CAPI pipeline TESTED working** — curl to `graph.facebook.com/v21.0/1713093836364588/events` with the token + `test_event_code` returned `events_received` OK; Test Events showed `Lead` **Processed** from Server, event_id preserved, SHA-256 email recognized as Email match key. Cloudflare dash won't render under browser automation → had user add DNS records manually.

**SCRUM-178 CODE — built, reviewed, DEPLOYED & live-verified 2026-06-19** (Go CAPI sender was already merged pre-this-session as api PR #10):
- **Site** (`unfyltered-site`, branch `scrum-178-meta-web`, PR #1 — OPEN): consent banner (`ConsentBanner.astro`, localStorage `unf_meta_consent`) + `src/scripts/meta-tracking.ts` (loads pixel only on consent, fires PageView/ViewContent/Lead/AppDownloadClick with shared event_id + posts server copy to `/v1/track/meta`). **DEPLOYED** via `npm run deploy` (rsync → `/var/www/unfyltered/`). Lead is on the city-page CTA (no waitlist form exists).
- **Admin** (`unfyltered-admin`, branch `scrum-178-meta-admin`, PR #1 — OPEN): settings toggle `meta_tracking_enabled` + `meta_pixel_id` input + CAPI status card (GET `/internal/meta/status`). **DEPLOYED** (rsync → `/var/www/unfyltered-admin/`). app_settings rows persisted (toggle=true, pixel id set).
- **App** (`unfyltered-app`, branch `scrum-178-meta-app`, PR #2 — OPEN, NOT deployed — needs device build): `facebook_app_events`+`app_tracking_transparency`, consent provider (opt-out default) + `meta_events.dart`, CompleteRegistration/Purchase hooks, native config. `flutter analyze` clean, 240+ tests pass. **Before store submit: `pod install` (with LANG/LC_ALL=en_US.UTF-8 — see [[reference_cocoapods_locale_fix]]) to pull FBSDK pods; device-test ATT + IAP.**
- **API CORS hotfix** (`unfyltered-api` PR #11 — **MERGED to main + deployed via deploy.sh**): `/v1/track/meta` had no CORS so the marketing site's cross-origin server-copy POST was blocked; added `withMetaTrackingCORS` (allowlists unfyltered.com/.in + www + localhost).
- **GOTCHA — intermittent Cloudflare 503** on the *cold* cross-origin POST from a freshly-loaded page (warm/curl/app all 202). Mitigated client-side: site retries the fire-and-forget POST once (lands on the warm conn). Verified: `last_delivery ok:true` per load. Browser pixel delivers regardless. Root cause likely a CF Bot-Fight/WAF/rate-limit rule on the api zone — future tuning if the retry ever isn't enough. **`unfyltered.in` redirects to `.com` in Caddy** (`/etc/caddy/sites/unfyltered.caddy`), so the site serves from `.com` only.

**Still TODO (post-merge / store):** merge the 3 OPEN frontend PRs; AEM 8 web-event config + SKAdNetwork (once events flow); app Privacy-Policy URL + switch Meta app Live + iOS/Android platform reg (bundle `com.unfyltered.app`, App Store id `6779211223`) + `pod install`; optional business verification; update `/legal/privacy.html` to describe Meta cookies for DPDP.
