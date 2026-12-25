---
name: reference-unfyltered-auth
description: "Unfyltered v5 multi-auth config — Firebase project, Google/Apple client IDs, MSG91 widget, backend endpoints"
metadata: 
  node_type: memory
  type: reference
  originSessionId: c2dd7001-1e4d-4a16-a9c1-1585ad5a529f
---

Unfyltered v1.1 multi-auth (contract-v5): phone (MSG91 OTP **widget**, not SendOTP) + Apple + Google, phone-canonical with ≥1 social linked for pairing/recovery (no passwords). TestFlight track; in-review v1.0 (phone-only SendOTP) left untouched.

**Firebase project (created 2026-06-15):** `unfyltered-d1b6c` (number `949939158176`). Apps: Android `1:949939158176:android:376923e56d7e8aba691dc5` + iOS `1:949939158176:ios:7603b38e4a7b0d72691dc5`, both `com.unfyltered.app`. Spark (free) plan. Firebase CLI on this Mac is logged in as **netsphere.official@gmail.com** → pull configs with `firebase apps:sdkconfig ANDROID|IOS <appId> --project unfyltered-d1b6c`. Config files written to `android/app/google-services.json` + `ios/Runner/GoogleService-Info.plist`.

**Google OAuth client IDs** (all 3 created; backend `GOOGLE_CLIENT_IDS` = all three, comma-sep):
- iOS  (type 2): `949939158176-gb7m67da95sm9rg646j5rgllrgvcjm4j.apps.googleusercontent.com`
- Web  (type 3, the backend audience / serverClientId): `949939158176-h2ir04e0rv60bli0hlli97lvt6njuu42.apps.googleusercontent.com`
- Android (type 1): `949939158176-51momu860k45gvssqloej7ri5lrn13bm.apps.googleusercontent.com`. Firebase Android SHA-1s registered (`firebase apps:android:sha:create <appId> <sha> --project unfyltered-d1b6c`, appId `1:949939158176:android:376923e56d7e8aba691dc5`): (1) DEBUG `016ef41d318bb85adb7100dbb81b9d013d787332`; (2) **UPLOAD key (reset 2026-06-12) `8ba7d3e1ec6da32e51c21d65473a7addf85b6555`** added 2026-06-18. **Still TODO for Play release: the Play App Signing KEY cert SHA-1** (different from the upload key — Google re-signs delivered builds; grab from Play Console → App integrity → App signing key certificate → add to Firebase). No local release keystore on this Mac (`key.properties` absent → debug signing fallback).
- gcloud CLI is logged in as `vehicleduniyanew@gmail.com`/`stepzsync-750f9` (WRONG account for unfyltered) — use the **Firebase CLI** (netsphere.official) for unfyltered Google/Firebase automation.

**Apple Sign In:** capability ALREADY enabled on `com.unfyltered.app` App ID (via ASC API, bundle res `6C357ZUSUV`; tool `tools/store-setup/enable_siwa.py`). Native SIWA aud = the bundle id `com.unfyltered.app` (= backend `APPLE_BUNDLE_ID` default). Team `PNQWDPQ48M`. App still needs the `com.apple.developer.applesignin` entitlement in the v1.1 build.

**MSG91 phone widget:** use the official **`sendotp_flutter_sdk`** (pub.dev) — `OTPWidget.initializeWidget(widgetId, tokenAuth)` → `sendOTP({identifier})` → `verifyOTP({reqId, otp})` returns an access token. Shubhly's working widget: id `36656b6d3552313039373432`, tokenAuth `515542THY0A44G6a01e6b6P1` (reuse to start, or create a dedicated Unfyltered widget mirroring Shubhly's SMS config). Account `netsphere` shared (see [[reference-ntpl-otp]]). This path makes the SendOTP DLT-template problem moot.

**Backend (v5, built + green, committed local 39f5362, NOT yet deployed):** `/v1/auth/apple`, `/google` (login or `409 phone_required`+link_token), `/msg91/verify {access_token}` (verify widget token → session), `/otp/verify` gains `link_token`, `/link/apple`, `/link/google`. `internal/oauth` (Apple/Google JWKS verify) + `internal/msg91widget` (access-token verify) + migration 0029 `auth_identities`. On deploy: set `GOOGLE_CLIENT_IDS` (above) + `APPLE_BUNDLE_ID=com.unfyltered.app` in prod `.env`.

**PENDING:** Flutter v1.1 build (sendotp_flutter_sdk + sign_in_with_apple + google_sign_in + iOS URL scheme/REVERSED_CLIENT_ID + SIWA entitlement + Android SHA-1 + auth UI + pairing/recovery) → TestFlight; deploy v5 backend + env; add Android SHA-1 to Firebase; `/me` auth block + change-phone recovery. **Test number for OTP delivery: 9826141635.**
