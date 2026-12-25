---
name: reference-stepzsync-asc-pricing
description: "StepzSync App Store Connect IDs, subscription products, and the API key for pricing/availability work"
metadata: 
  node_type: memory
  type: reference
  originSessionId: 6f51674e-ae91-4a49-aa1d-b16f9288beca
---

App Store Connect setup for **StepzSync** iOS subscriptions (use the ASC API for pricing/availability — the UI is slow for 25-country runs).

- **App:** "StepzSync - Step Counter Race" — app id `6752641870`, bundle `com.health.stepzsync.stepzsync`.
- **Subscription group:** `21842857` ("Stepzsync"). Products:
  - `premium` (id 6758195487) — Monthly, APPROVED.
  - `premium_6months` (id 6780450184) — SIX_MONTHS, **created 2026-06-15**, MISSING_METADATA (needs a review screenshot + submission with a build before it's purchasable).
  - `premium_yearly` (id 6758195514) — Yearly, APPROVED.
  - `country_wide`, `world_wide` — unused leftovers (the app code does NOT reference them).
- **App uses** product ids `premium` / `premium_6months` / `premium_yearly` (see `lib/models/subscription_models.dart` `getAllPlans()`; the store query in `payment_service.dart` is data-driven from that list).
- **Pricing model:** per-country prices come from a spreadsheet (`~/Downloads/StepzSync_Pricing_25_Countries_*.xlsx`), mapped to Apple **price points** (nearest point when no exact match, e.g. CHF .99→.00). App is restricted to **25 territories** (the spreadsheet's countries).

**ASC API key:** `~/Downloads/AuthKey_554JGG6F22.p8` (this `.p8` is the secret — never commit/echo it). Key ID `554JGG6F22`, Issuer ID `9d4fd327-d22d-4b2d-a40d-5b4e370c52b2`. JWT = ES256, aud `appstoreconnect-v1`, exp ≤ 20 min.

**API gotchas learned:**
- Price points need a future `startDate` (≥ tomorrow) for an already-APPROVED product ("Initial price cannot be created again"); use `preserveCurrentPrice:true` to not disturb existing subscribers. A brand-new product takes the initial price immediately (no startDate).
- A new subscription has NO territory availability until you POST `subscriptionAvailabilities` — price calls 409 until then.
- App availability v2: the `appAvailabilities` object already exists, so flip per-territory via `PATCH /v1/territoryAvailabilities/{id}` `{available}`; inline-create ids must be `${local-id}` format.
- `limit[...]` caps at 50.
