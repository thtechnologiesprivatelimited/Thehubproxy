---
name: project-hotel-apps
description: "Premier Hotel + Hotel Dhingra — twin Flutter/Firebase RTDB hotel apps at ~/Development/hotel-projects; converged architecture, deploy + access gotchas"
metadata: 
  node_type: memory
  type: project
  originSessionId: e8d8c771-f9c4-42c9-9f87-2d1ce8ac901c
---

Two sibling hotel-management apps (same codebase lineage, package name `dhingra_residency` in BOTH pubspecs) for two Jabalpur hotels, organized 2026-06-10 under `~/Development/hotel-projects/`:
- `premier-hotel/` (was `~/Development/premier_hotel`; remote github.com/hoteldhingra/premier_hotel, Firebase `premierhotel-e7309`, appId com.premier_hotel.premier_hotel). Has a premier-only **hourly-rent feature** (`data/room_rent_config`, add/view_hourly_rent) that must survive any future port.
- `hotel-dingra-netsphere/` (remote github.com/netsphereofficial-jpg/hotel-dingra-netsphere, Firebase `dhingra-residency`, appId com.dhingra_residency.dhingra_residency). Has bulk_whatsapp UI + WhatsApp-on-checkout that premier lacks (hotel-specific RML Connect config).

Converged 2026-06-10 on branch `feature/convergence-v1.1.0` in both (NOT pushed — user chose local-only): client DatabaseService (shared rooms listener + TTL caches, no voucher polling) + server-side scheduled Cloud Functions (applyLateCharges */5, cleanUpOldData 03:00 IST, flagExtendedCleaning 13:30 IST, topUpVoucherIndex on-write). 8 production bugs fixed in both; 50 Flutter + 31 jest tests each.

**Why:** RTDB bills bandwidth — the old 5s voucher polling and per-navigation listeners were the cost leak; client-side scheduled work (late charges, cleanup) was unreliable because it only ran with the app open.

**Verified 2026-06-10: the two apps do NOT share Firebase.** Different projects (premierhotel-e7309 #1049885031847, asia-southeast1 RTDB vs dhingra-residency #394318861334, us-central1), plain `Firebase.initializeApp()` (no Dart override), dhingra project contains exactly 1 Android app + 1 DB instance, and live data differs (premier 8 rooms vs dingra 63). It LOOKS shared because premier's pubspec is still named `dhingra_residency`, `.firebaserc` lists both projects, and backend constants mention both.

**SECURITY: both RTDBs are world-readable (and effectively world-writable) — no Firebase Auth anywhere (firebase_auth not even a dependency; login is an in-app PIN stored IN the database).** Guest PII/payments/staff PINs publicly reachable via plain REST. Locking rules without adding auth would break both apps.
- **Lockdown prep shipped in v1.1.1+3** (2026-06-10): anonymous device sign-in at startup (`lib/services/auth_service.dart`), locked rules at `backend/database.rules.locked.json`, staged plan in `SECURITY_ROLLOUT.md` in both repos. **Rules NOT flipped yet** — order is: enable Anonymous provider in console → all hotel phones on v1.1.1+3 → publish locked rules. Programmatic rules/auth-config writes are permission-blocked in this environment — console steps documented instead.
- **applyLateCharges OOM crash found+fixed** the same day: the unindexed orderByChild('status') query downloaded the whole voucher history every 5 min → signal-6 OOM in 256MiB (Cloud Scheduler code 14). Rewritten to rooms-prefilter (`isLateChargeCandidate`), redeployed to dhingra-residency, manual scheduler run verified success (empty status).

**Gotchas:**
- **Firebase account access**: `dhingra-residency` deploys via `netsphere.official@gmail.com` (deployed 2026-06-10, all 8 functions live). `premierhotel-e7309` is NOT accessible from any CLI account on this machine (not netsphere/qbhishek001/vehicleduniyanew/jabalpurcomputer18) — owner account unknown, likely the client's. Premier functions NOT deployed yet → the v1.1.0 premier APK (voucher polling removed) must NOT go on hotel phones until `cd premier-hotel/backend && firebase deploy --only functions --project premierhotel-e7309` runs under an account with access.
- User-log keys are 18-digit `idGenerator()` time keys + 2-char base36 suffix (new); report queries need the `` end-sentinel (in `data/logic/report_key_range.dart`). Server payment keys must use `istIdKey()` — epoch keys are invisible to reports.
- Client "Late checkout" (₹100 Non-AC) and server "Late Charge" (₹200 hourly) are SEPARATE systems distinguished by remark string — never unify the remarks.
- RTDB rules are console-managed in both projects — never add a `database` block to firebase.json. Pending manual console task: `.indexOn: ["status"]` on `data/day_voucher` + `data/night_voucher` (both projects).
- Both apps sign release builds with the DEBUG keystore (pre-existing; no release keystore exists).
- Both `main.dart` files contain a remote kill-switch (GitHub raw file check that exits the app if it returns '0') from the original developer.
