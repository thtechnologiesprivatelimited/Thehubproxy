---
name: StepzSync — step-racing Flutter app
description: Flutter step-counting race app at ~/Development/stepzsync (Firebase project stepzsync-750f9, multi-platform Android/iOS/Web). Today 100% Firebase; "races + race creation + step sync" hot path being migrated to self-hosted Hetzner backend.
type: project
originSessionId: 3ee618c4-cf1e-4082-9e50-2cfbedaa88c9
---

**App concept:** Step-counting competition / racing. Users join races (location-based, marathon, quick, solo), step counts pulled from HealthKit (iOS) / Health Connect (Android), real-time leaderboards, includes 5-level AI bot competitors, marathon races with deadlines, race chat, friends, race invites, in-app subscriptions.

**Stack:**
- Flutter (Dart) — multi-platform: `android/`, `ios/`, `web/`
- pubspec name: `stepzsync`; GetX state management; `health` + `pedometer` packages
- Firebase project: **`stepzsync-750f9`** (region `us-central1`)
- Different Firebase project from Vehicle Duniya — always run `firebase use` before deploy
- Crash reporting via Sentry (`sentry_flutter` v8.13.0)

**Firebase footprint (current — 100% Firebase backend):**
- Firestore: 20+ collections; hot path is `races/{raceId}` doc + `races/{raceId}/participants/{userId}` subcollection
- Cloud Functions: 45+ functions in two codebases (`functions/`, `stepzsync-functions/`), Node.js 20
- Firebase Auth: Email/password + Google + Apple Sign-In (no phone)
- Firebase Storage: profile images only (`profile_images/{userId}/`)
- FCM: topic-based race notifications (`race_{raceId}`, `race_active`, etc.)
- Realtime DB declared in pubspec but **unused**
- 42 active `.snapshots()` listeners across the app

**Top-level layout:**
- `lib/` — Dart source
- `android/` / `ios/` / `web/` — platform projects
- `functions/` and `stepzsync-functions/` — two Cloud Functions codebases (BOTH active per `firebase.json`); also a stale `firebase_functions/` folder that is NOT in `firebase.json` — verify before deploying
- `assets/`, `docs/`, `translation_sheets/`
- ~80+ root-level `*.md` audit/fix docs — search these before re-asking solved questions

**Hot path / scale signals:**
- Each active racer writes step delta every ~1 second to `participants/{userId}` (highest write frequency in app)
- Bots updated server-side every 1 minute by `updateBotPositions` (5 fixed difficulty levels: 0.83 m/s → 2.78 m/s)
- Scheduled push 3x daily IST (morning/afternoon/evening engagement)
- `remindInactiveRaceUsers` runs every 5 min during races
- Per-race typical: 20–100 participants; concurrent active races estimated 10–50
- Self-projected scale economics: ~$0.42/user/mo on Firebase → 1k users $424/mo, 10k $4,240/mo, 100k $42k/mo. That cost curve is the driver for the Hetzner migration.

**Race state machine** (statusId): `0 pending → 1 scheduled → 3 active → 6 ending → 4 completed`, with `7 cancelled` as terminal.

**Hetzner target box:** `netsphere-prod` — CPX42 in Nuremberg at `91.99.100.173` (provisioned 2026-05-09). See [`server_hetzner_netsphere.md`](server_hetzner_netsphere.md) for SSH access, hardening status, and stack install plan. Latency from India ~150ms (acceptable; Singapore replica candidate at scale).

**Migration scope (moving to Hetzner):**
- Race CRUD + lifecycle state transitions
- Participant join/leave + step sync writes (the hot write path)
- Leaderboard real-time fanout (replace Firestore listeners with WebSocket / SSE)
- Bot position updates
- Scheduled jobs: auto-start scheduled races, auto-end marathons, engagement pushes, race countdowns
- Server-side step rate validation (>220 steps/min cap from `validateStepRate`)
- Race invitations, showcase race curation

**Stays on Firebase (recommended hybrid):**
- Firebase Auth (Hetzner backend validates ID tokens via Admin SDK)
- FCM (push notifications)
- Firebase Storage (profile images, low-freq writes)
- Low-frequency collections: user profiles, friends, chat (not worth migrating yet)
- Sentry / Analytics

**Key files (verify line numbers — code evolves):**
- `lib/models/race_models.dart` — RaceModel + RaceParticipantModel schemas
- `lib/services/race_service.dart` — race creation, start, sync orchestration
- `lib/services/race_repository.dart` — joinRaceApiCall / startRaceApiCall / endRaceApiCall / getRaceStream
- `lib/services/race_state_machine.dart` — status transitions with transactions
- `lib/services/race_step_sync_service.dart` — pedometer baseline delta sync (the hot write path)
- `lib/services/race_bot_service.dart` — client-side bot creation (server now drives movement)
- `lib/controllers/race/races_list_controller.dart` — has known N+1 query issue per `CRITICAL_FIX_N_PLUS_ONE.md`
- `functions/index.js` + `functions/scheduled/botUpdateScheduler.js` — server logic to port
- `firestore.rules` — security model (participant userId immutability)
- `firestore.indexes.json` — 5 composite indexes to mirror in Postgres

**Quick commands:**
```
cd ~/Development/stepzsync
flutter pub get
flutter run                              # picks first available device
firebase use                             # MUST print "stepzsync-750f9" before deploys
firebase deploy --only functions         # both codebases per firebase.json
firebase deploy --only firestore:indexes # 5 composite indexes
firebase deploy --only hosting           # web build at build/web
```

## ✅ Auto-Win Bug Fix — Server-Authoritative Migration (2026-05-09)

**Status: FULLY DEPLOYED to stepzsync-750f9 (us-central1) on 2026-05-09:**
- ✅ 6 Cloud Functions live: `submitRaceSteps`, `joinRaceCallable`, `startRaceCallable`, `endRaceCallable`, `leaveRaceCallable`, `onRaceActivated` trigger
- ✅ 61 Firestore composite indexes deployed (recovered from disaster + comprehensive coverage from deep code grep)
- ✅ `firestore.rules` deployed — clients are now BLOCKED from direct writes to step / distance / calories / rank / finalRank / isCompleted / finishOrder / baselineSteps / baselineFrozenAt / lastAcceptedFromTs/ToTs/Nonce on participants
- ✅ Smoke tests passed — Callables return UNAUTHENTICATED for anonymous calls
- ⚠️ **OLD Flutter installs in production will now silently fail on direct step writes.** They MUST be updated to the new build (route through `RaceAuthoritativeService`). Once the user ships the new Flutter app and users update, the auto-win bug is structurally killed.

**🚨 Incident learned (2026-05-09):** Ran `firebase deploy --only firestore:indexes --force` thinking it would only ADD the new step_ledger indexes. The `--force` flag treated `firestore.indexes.json` as the source of truth and deleted 21 production indexes that were never tracked in git (they had been auto-suggested via the Firebase Console URL pattern from query-failure errors and never synced back to JSON). Recovery: rebuilt `firestore.indexes.json` from a Python script that greps every compound `.where(...).where(...)` and `.where(...).orderBy(...)` in the codebase (67 unique signatures → 58 valid indexes). Re-deployed without `--force`. **Rule for next time: never run `firestore:indexes --force` against prod. Always run without `--force` first to see the diff, and synchronize JSON before destructive deploys.**

**What was done in code:**
- NEW Cloud Function module `functions/race_authoritative.js` — single write path for race state. Exports: `submitRaceSteps`, `joinRaceCallable`, `startRaceCallable`, `endRaceCallable`, `leaveRaceCallable`, `onRaceActivated` (Firestore trigger).
- NEW Flutter wrapper `lib/services/race_authoritative_service.dart` — singleton calling the Callables.
- `firestore.rules` rewritten — clients cannot write `steps`, `distance`, `calories`, `rank`, `finalRank`, `isCompleted`, `finishOrder`, `baselineSteps`, `baselineFrozenAt`, `lastAcceptedFromTs/ToTs/Nonce` on participants. Only Cloud Functions can.
- `firestore.indexes.json` — added two indexes for `races/{id}/step_ledger` (audit trail).
- Refactored: `RaceService.startRaceApiCall`, `endRaceApiCall`, `updateParticipantRealTimeData`, `joinRace`, `joinRaceAsUser`, `_checkRaceCompletion`; `RaceRepository.{join,leave,start,end}RaceApiCall`; `RaceStepSyncService` hot-path delta submission; `FirebaseService.{addParticipantToRace, removeParticipantFromRace, updateParticipantProgress, createRaceWithParticipants}`; `quick_race_controller._findAndJoinMatchingQuickRace`; `race_bot_service.addBot/addBotsToRace`.
- Full design + deploy runbook in `SERVER_AUTHORITATIVE_RACES.md` at repo root.

**The contract (six invariants enforced atomically inside `submitRaceSteps`):**
- I1: race must be active (statusId 3 or 6)
- I2: `fromTs >= race.actualStartTime` ← **kills the auto-win bug**
- I3: `fromTs >= participant.lastAcceptedToTs` (no overlapping windows)
- I4: timestamp sanity (`toTs > fromTs`, `toTs <= now+5s`)
- I5: rate cap at 220 spm (auto-caps, never rejects legit users)
- I6: idempotency on `clientNonce` (safe network retries)

**Deploy order:**
1. `firebase deploy --only functions` (race_authoritative + index re-export)
2. `firebase deploy --only firestore:rules` ← cutover point
3. `firebase deploy --only firestore:indexes` (2-5 min build)
4. Flutter rebuild + ship app
5. Smoke test: create race, start, do NOT walk as creator → verify steps stay 0

**Why it's structurally final:**
Previous 6 fixes (BASELINE_FIX, RACE_STEP_BUG_FIX, STEP_SYNC_FIX, STEP_TRACKING_FIXES, RACE_TRACKING_OPTIMIZATIONS, SERVER_RACE_COMPLETION) all tried to make the client trustworthy. None could succeed because pedometer / HealthKit / multi-device / app-restart surface area is too large. This migration removes the client's ability to mutate race progress at all — Firestore rules reject direct writes, Cloud Function is the only path, and I2 alone kills the bug because pre-race-timestamp submissions cannot enter the ledger.

---

## 🔴 #1 Motivation for Hetzner migration: Auto-Win Bug

**Persistent bug (the actual driver, not just cost):** Race creator (or sometimes any participant) "wins" the race instantly without walking. Has been patched 6+ times client-side (see `BASELINE_FIX_DOCUMENTATION.md`, `RACE_STEP_BUG_FIX_SUMMARY.md`, `STEP_SYNC_FIX_SUMMARY.md`, `STEP_TRACKING_FIXES_COMPLETE.md`, `RACE_TRACKING_OPTIMIZATIONS_COMPLETE.md`, `SERVER_RACE_COMPLETION.md`) — bug keeps recurring because the architecture is wrong, not the patches.

**Root cause:** Client owns the baseline + step delta. Cloud Functions run after-the-fact and cannot reject a delta computed with a corrupted baseline — by the time the function fires, the bad number is already in Firestore. Recurring failure modes:
- HealthKit / Health Connect historical backfill — valid step events with pre-race timestamps get attributed as race steps
- Race condition: pedometer stream fires before baseline is persisted to Firebase
- Race creator's accumulated daily steps flood in if baseline isn't captured BEFORE race goes active
- Stale baseline from previous race not cleaned up
- Multi-device: Device B's local cache disagrees with server state
- Android OEM pedometer reset on reboot

**Architectural fix the Hetzner backend MUST enforce (non-negotiable for migration to be worth doing):**
1. **Server captures baseline** at the moment race transitions to `active` (server-side state machine owns the timestamp)
2. **Step submissions are deltas with timestamps**, never totals: `POST /races/:id/steps { steps_walked, from_ts, to_ts }`
3. **Reject `from_ts < race_started_at`** — kills HealthKit backfill bug
4. **Reject overlapping windows** — enforce `from_ts >= last_accepted_to_ts` per (user, race)
5. **Reject impossible rates server-side** — `steps / (to_ts - from_ts) <= 220 steps/min`
6. **Server holds the cumulative** — client display derived from server state via WebSocket push; client never sends "my total is X"
7. **Creator is just another participant** — no special code path, baseline frozen identically to other joiners

WebSocket replaces 42 Firestore listeners (separate optimization from the bug fix).

## Cost context (secondary motivation)

Firebase costs scale linearly with users (~$0.42/user/mo per their own scalability analysis). At projected 10k+ users the Firebase bill enters $4k+/mo while a single Hetzner CPX server runs the same hot path for $30–60/mo. Race step-sync writes are the cost driver. But the auto-win bug is what's actively breaking user trust right now — cost savings are bonus.

**How to apply:**
- This is a Flutter project — use Android Studio or VS Code.
- Different Firebase project from Vehicle Duniya — always run `firebase use` before deploy.
- Two active Cloud Functions codebases (`functions/`, `stepzsync-functions/`) — check both when reasoning about server logic.
- After Hetzner migration: client uses Firebase Auth for tokens, Hetzner backend (Node + Postgres + Redis + WebSocket) for race data; everything else stays on Firebase. Don't refactor non-race code into the Hetzner backend without a fresh decision.
- Pile of `*.md` docs at root is intentional — past decisions live there.
