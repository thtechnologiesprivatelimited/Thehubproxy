---
name: stepzsync-meta-ads
description: "Meta (Facebook) app-install ads setup for StepzSync — canonical app/dataset ID, registered platforms, and what's still pending"
metadata: 
  node_type: memory
  type: reference
  originSessionId: 54d5c5ef-d9d5-43c1-98c9-1f1ff96a5012
---

StepzSync runs **Facebook app-install ads** via the Meta SDK (`facebook_app_events`) + Conversions API for App Events.

**Canonical Meta app = the Live "Stepzsync" app, ID `936353558746891`** — which is ALSO the App Events dataset (used for the SDK App ID, the iOS `fb…` URL scheme, and the CAPI `DATASET_ID`). Two decoys to IGNORE: the stale FB App `1579104239794379` (was hard-coded in old native config; replaced 2026-06-10) and the web pixel `1261137549196498` (wrong tool — that's for browser funnels, not app installs).

Platforms registered on the app: iOS bundle `com.health.stepzsync.stepzsync`, Android pkg `com.netsphere.stepzsync` (intentionally different).

**Live + verified as of v6.0.2+92 (2026-06-10):** SDK + Client Token (`19d9fb…8d2a`) wired on both platforms, ATT on iOS, events via a `MetaService` singleton — `Activated App`/install (auto), `Completed Registration` (new signup), `CreatedRace`, `Subscribe`/`Purchase`. Install + activation + registration **confirmed in Test Events**. Client Token is embedded in app config (semi-public, fine to commit); the CAPI access token is a TRUE secret → `defineSecret` only.

**Business wiring DONE:** app `936353558746891` is now OWNED by the funded portfolio **"Stepzsync Tech" (`899034969141428`)** and shared with ad account **StepzsyncTech `3824624867847456`** (the one with funds). Dataset toggles set: auto event logging ON, advanced matching ON, iOS-14 AEM ack.

**Still optional/pending:** (1) launch the **App Installs** campaign in Ads Manager (ad account `3824624867847456`) — REQUIRES StepzSync to be live on the Google Play / App Store (status unconfirmed as of this note); (2) server-side CAPI is fully coded (`functions/meta_capi.js` → callable `logMetaConversion`, dedups against the SDK event by `eventId`) but DORMANT until `META_CAPI_TOKEN` secret is set + `firebase deploy --only functions:logMetaConversion`. See [[project_stepzsync]].
