---
name: reference_unfyltered_env_hardcoded
description: "Unfyltered APP env defaults HARDCODED to PROD (temporary, pre-launch) because Xcode/Android-Studio debug builds weren't applying --dart-define-from-file; MUST secure/revert before release"
metadata: 
  node_type: memory
  type: reference
  originSessionId: 68952516-23ff-43a9-9000-73ed92bccc7a
---

2026-06-20 — Nikhil's Xcode / Android-Studio **debug** runs were NOT applying `--dart-define-from-file=env/prod.json`, so the app fell back to `env.dart` defaults → `http://localhost:8080` → connection-refused on a physical iPhone (every `GET /v1/me` and `POST /v1/auth/apple` failed; talker showed it clearly). To unblock device testing now (secure later, per Nikhil), the PROD env content is hardcoded as the `String.fromEnvironment` **defaults**. A dart-define STILL overrides every value, so the AS `.run/unfyltered (prod)` config and fastlane (which forces env/prod.json) are unaffected.

**Hardcoded (defaults now = prod), app `main`:**
- `lib/core/env.dart`: `API_BASE_URL` → `https://api.unfyltered.com`; `ENV` → `prod`; `META_APP_ID` → `949004218170279`; `META_CLIENT_TOKEN` → `fd94f4a297b342107aec6582af28257e`. (msg91 widget id/token + Google iOS/Web client ids were ALREADY hardcoded defaults before this.)
- `lib/features/plus/data/purchases_service.dart`: `RC_API_KEY_IOS` → `appl_SeTZWIjlufWgvvkILhlqqkKwLna`; `RC_API_KEY_ANDROID` → `goog_DYaWVnBIgQOtpNudLQsjAETbnsc`.
- `SENTRY_DSN` left empty (Sentry stays inert) — see [[reference_unfyltered_logging]].

**⚠️ BEFORE RELEASE / SECURITY PASS:** revert these defaults to localhost/dev (or empty) and move client secrets out of source. Each `String.fromEnvironment` is `const` → the value is **compiled into the binary** (anyone can extract it from the IPA/APK). Also flips `Env.isProd`→true so debug device builds now enable Crashlytics + Meta/ATT. Side effect that's now desired: bare debug builds hit the live backend, which also unblocks reproducing the Apple sign-in loop against prod. Related: [[reference_unfyltered_auth_loop_fix]].
