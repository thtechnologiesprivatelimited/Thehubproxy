---
name: reference_stepzsync_staged_server
description: "StepzSync launch-blocker server fixes — Cloud Functions DEPLOYED 2026-06-15; only the hardened Firestore rules remain staged (undeployed)"
metadata: 
  node_type: memory
  type: reference
  originSessionId: 6f51674e-ae91-4a49-aa1d-b16f9288beca
---

After the 2026-06 aggressive-testing pass on [[project_stepzsync]], the CRITICAL/HIGH launch blockers were fixed. CLIENT fixes shipped in APK 6.0.2+97. The Cloud Functions fixes were **DEPLOYED to `stepzsync-750f9` on 2026-06-15** via a targeted by-name deploy (no `--force`, update-only, zero deletions). Only the Firestore rules (C1) remain STAGED — Nikhil chose to leave the rules for now.

**Deploy method that worked (reuse — there are TWO functions codebases, `default` + a stray `stepzsync-functions`/helloWorld; targeted by-name deploy avoids the other codebase AND can't delete anything):**
`firebase deploy --only "functions:NAME1,functions:NAME2,..." --project stepzsync-750f9 --non-interactive`. The 8 deployed: submitRaceSteps, onParticipantUpdated, onRaceStatusChangedStats, validateAppleReceipt, validateGooglePlayPurchase, restorePurchases, checkSubscriptionStatus, trialExpiryChecker.

**DEPLOYED Cloud Functions changes (now LIVE):**
- `functions/index.js` — C3 HoF idempotency (transactional `hallOfFameProcessed` claim, stops at-least-once double-increment) in `onRaceStatusChangedStats`; C4 showcase RADFF window = 10 min for `isShowcase` races in `onParticipantUpdated` (was `max(60, durationMins)` → stuck in ENDING ~24h).
- `functions/subscriptions/validators/{apple,google}Validator.js` — C2: `premium_6months → premiumSixMonths` + features block (else 6-month purchase granted `features.free`).
- `functions/race_authoritative.js` + `functions/lib/stepValidation.js` — H1-H4: `submitRaceSteps` sources I2/I3/I4 from the shared fuzzed module (added `validateNoOverlap`; no behavior change). Jest 579/579.

NOTE: deploy warns Node 20 runtime decommission **2026-10-30** + firebase-functions SDK 4.9.0 outdated + functions.config() deprecated (March 2027) — future-dated, not blockers, but worth scheduling a runtime/SDK upgrade.

**Firestore rules — C1 (the #1 hole, STAGED SEPARATELY, do NOT auto-deploy):**
- The live `firestore.rules` ends with a recursive catch-all `match /{document=**}{ allow read,write: if request.auth != null }` that OR-grants every authed user read+write to EVERYTHING — defeating the participant step-lock (auto-win), subscription lock, payments, PII.
- Hardened replacement written to **`firestore.rules.hardened`** (NOT wired into firebase.json, can't deploy by accident). Behavioral proof: `test/rules/firestore_rules.test.mjs` (11/11 pass via emulator — denies steps=99999, self-premium, catch-all; preserves cross-profile reads, admin grants, presence).
- **MUST VERIFY before promoting:** (A) admin docs are keyed by auth uid (the admin app queries admins BY EMAIL — if email/random-keyed, `isAdmin()=exists(admins/{uid})` is always false and the whole admin app breaks); (B) the relaxed `isSignedIn()` reads (user_profiles, user_xp, season_xp, seasons) expose nothing PII you don't want. Promote: `cp firestore.rules.hardened firestore.rules && firebase deploy --only firestore:rules` after the emulator test passes.

**Deliberately deferred:** H7 (per-race MapController tag) — would break 4+ untagged `Get.find<MapController>()` incl. `tutorial_bot_driver.dart`; nav discipline (offAll shell) already prevents the cross-race bleed.
