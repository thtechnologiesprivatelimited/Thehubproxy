---
name: reference_unfyltered_firebase
description: "Unfyltered Firebase / FCM / APNs push config — project, sender id, APNs key, CLI state (IDs + paths only)"
metadata: 
  node_type: memory
  type: reference
  originSessionId: ff681588-2852-4146-9ddb-a5a276d84c8b
---

Firebase + push config for [[project_unfyltered]] (verified in Firebase console + CLI 2026-06-18). **IDs/paths only — no `.p8` contents or secrets stored.**

- **Firebase project:** display `unfyltered`, project id **`unfyltered-d1b6c`**, project number / **FCM Sender ID `949939158176`**. Billing = **Spark (free)** plan (fine — backend email/digest run on the self-hosted Go worker, not Cloud Functions). Firebase CLI is **logged in** on this Mac (`firebase projects:list` shows it).
- **FCM API:** Cloud Messaging **API V1 = Enabled**; legacy HTTP/XMPP = disabled. Backend uses a service-account JSON (`FCM_SERVICE_ACCOUNT_JSON` env on netsphere-prod) → "FCM push enabled" in api logs.
- **iOS APNs = READY (not a blocker):** Apple app bundle **`com.unfyltered.app`**. APNs **Authentication Key** uploaded to Firebase → Cloud Messaging for **BOTH Development + Production**: **Key ID `B6UMLGZZPP`, Team ID `PNQWDPQ48M`** (Team matches [[reference_apple_credentials]]). The `.p8` is at **`~/Downloads/AuthKey_B6UMLGZZPP.p8`** (path only). So iOS push delivers in both sandbox (debug/cabled) + production (TestFlight/App Store).
- **Other `.p8` keys in ~/Downloads:** `AuthKey_PA2QJC6K96.p8` = ASC API key (see [[reference_apple_credentials]]); `AuthKey_554JGG6F22.p8` = additional Apple key (purpose unconfirmed). `AuthKey_B6UMLGZZPP.p8` is the APNs one.
- **Web Push:** a VAPID key pair exists (generated 2026-06-18), prefix `BKU8kzSGQJVljtFsbTdrXkNMT8Ek...` (not currently used — app is iOS/Android).
- **Client config files in repo:** `unfyltered-app/ios/Runner/GoogleService-Info.plist` + `unfyltered-app/android/app/google-services.json` (both present/committed).

**Bottom line for notification work:** iOS + Android push are fully wired (FCM V1 + APNs key both envs). The only remaining email-deliverability config is a DMARC TXT record. See [[reference_unfyltered_notifications]].
