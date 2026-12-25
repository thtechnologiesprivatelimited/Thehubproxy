---
name: reference_stepzsync_server_positioning
description: "StepzSync server-authoritative race-positioning — branch, feature flags, and the exact OFF→ON activation sequence (server deploy NOT done yet)"
metadata: 
  node_type: memory
  type: project
  originSessionId: 989b2d96-c2cf-4307-ace2-156638bcceb4
---

Fix for the **Android↔iOS race discrepancy** (each device sees *itself* ahead). Root cause was client display inconsistency, not a missing layer: the server layer already exists (`submitRaceSteps` + `updateRaceRanks`/`rankUpdater.js`), but the client rendered its OWN distance optimistically (pedometer ~8×/s) and re-sorted gap/markers by raw `distance` client-side, so each device sorted itself to the top. Plus device clock skew silently got steps rejected (FUTURE_TIMESTAMP/OVERLAPPING_WINDOW, no retry).

**Branch:** `feature/server-authoritative-positioning` (off old HEAD `fb0fd7f`; ~139 files uncommitted = all of Phases 1–5; prod functions were deployed FROM this working tree across prior phases). Built **APK 6.0.2+100**.

**Approach (confirmed by user):** leverage existing server layer; consistency-first + smoothing — own position/rank/gap/marker render from SERVER (dead-reckoned interpolation), own step-count NUMBER stays instant. Everything behind feature flags; flag-OFF = byte-for-byte current behavior; tutorial (Maya is client-only) + solo races always stay legacy.

**New files:** `lib/config/race_sot_flags.dart` (2 flags, hydrated once at startup from Firestore `config/race_flags`, default OFF), `lib/services/clock_offset_service.dart` (EMA device→server offset from `serverNowMs`), `lib/utils/race_interpolation.dart` (pure: `ServerDistanceSample`, `renderDistanceKm`, `compareRankKeys` — mirrors rankUpdater.js, pace-clamped to 350 SPM, `kMaxExtrapolationSec=1.5`). 3 test files (22 tests). Server: additive `serverNowMs` in every `submitRaceSteps` return.

**Tests green:** 22 new + 388 flutter unit + 579 jest, zero regressions.

**LOCKED 2026-06-17:** all work committed on branch `feature/server-authoritative-positioning` (commit `97c0102`), tagged `race-flow-verified-b101`, APK `6.0.2+101` on Desktop. Tree clean — safe base to branch a NEW feature from. No GitHub origin (only an unmounted local `backup` volume remote), so it's locked locally only. User signed off: "everything is working absolutely fine."

**STATUS as of 2026-06-17 (flags now ON):**
- DEPLOYED to prod: `submitRaceSteps` (serverNowMs) + `joinRaceCallable` (started-race gate, below). `config/race_flags` doc = `{serverAuthoritativePositioning:true, clockSyncEnabled:true}` (only Phase-5 builds read it; current released app has no flag code → inert for live users).
- CLOCK-SKEW FIX (important): adversarial verify caught that `_captureServerDistances` + `serverRenderDistanceKm` used DEVICE time → two devices diverged. Fixed: both now use `ClockOffsetService.serverNow()`. This was the actual "same on both devices" gap.
- Positioning/clock-sync code is IN-BRANCH only (no APK built per user) — goes live for users when the next build ships; flags already ON so it activates on install.
- Rollback any time = flip the Firestore flag back to false (no deploy, no rebuild).

**Related same-branch work (2026-06-17), NOT yet built into an APK:**
- Started races (statusId>=3) no longer joinable — server `joinRaceCallable` rejects (DEPLOYED, live now: old clients get a graceful "not open for joining" toast on started/active-showcase races until the new build hides the button); client `canJoinRace` hides Join (in-branch).
- showcaseRaceManager left at original count (statusId 1||3) — a "count only 0/1" attempt was REVERTED (caused ~290-race accumulation; verified).
- Post-tutorial PERSONAL race: tutorial win card "Start my first race" → `OnboardingCoordinator.enterFirstRealRace()` → `QuickRaceController.createAndStartQuickRace(soloVsBot:true, distanceKm:1.0)` (skips matchmaking+paywall, 1v1 vs beatable level-1 server bot, lands on race map). This is Nikhil's "every new user gets their own race that bot-fills + auto-starts" model.
- Pinch-zoom tutorial em-dash removed (tutorial_race_overlay.dart).
- **Post-tutorial flow REWORKED to a PUBLIC race join (Nikhil's choice over the solo bot quick race):** win card "Start my first race" → `enterFirstRealRace()` → NEW callable `createFirstPublicRace` creates a SYSTEM-organized (organizerUserId=SYSTEM_SHOWCASE_UID, so the user isn't organizer → join gate runs) PUBLIC race (raceTypeId 3, isFirstRace:true, 3 beatable bots seeded, location title e.g. "San Francisco 1K Open Run") → opens RaceMapScreen as not-joined participant. **Join gate = normal monetization** (free → ad/paywall, paid → join) — NOT skipped (soloVsBot paywall-skip REVERTED). **Mid-gap fix:** RaceMapScreen showed "waiting for organizer" (no Join btn) for not-joined scheduled races → added a Join button in getWidgetForType; and `joinRaceCallable` now STARTS isFirstRace races the moment the human joins (no scheduled wait) → instant ACTIVE; scheduled countdown suppressed for isFirstRace (RaceData gained `isFirstRace`). **Verified live on iOS sim end-to-end:** tutorial→win→public race→Join→rewarded-ad gate→joined→ACTIVE→racing vs bot Position#1, centralized steps accepted.
- **Deployed (targeted, no --force):** `createFirstPublicRace` (new), `joinRaceCallable` (started-race gate + start-on-join), `fillPublicRaceBotsBeforeStart` (isFirstRace skip), plus earlier `submitRaceSteps`. Quick-race title also renamed from "Quick Race {dist}" to "{City} {dist} Run".
- Prominent minimizable RDAFF countdown banner added (race_map_screen.dart countDownTimer ~1403) for the still-racing user when someone finishes first.
- **iOS-sim live test (2026-06-17) found + fixed a real bug:** RDAFF countdown never started for QUICK/TUTORIAL races (raceTypeId 5) — race_map_controller.dart:3227 gated `_startEndingCountdown` on `!isQuickRace`, so on status 6 (ENDING) formattedTime stayed 00:00 and the RDAFF timer (pill AND new banner) showed 00:00. Fixed by removing `!isQuickRace` (now all non-marathon races start the RDAFF countdown). Verified live: full tutorial 11 beats, pinch text (dash-free), win card ("Start my first race"/"Explore the app first"), personal race (Quick Race 1KM vs beatable bot, no paywall/matchmaking), centralized step pipeline (submitRaceSteps accepted + 350-SPM cap firing), and RDAFF window opening (Maya wins → status ENDING). Live re-confirm of the running timer after the fix still pending a rebuild. Two non-fatal log noise items also seen: `raceScheduleTime:'Active'` FormatException parse + "Duplicate GlobalKeys" during retry-tutorial navigation.

Related: [[reference_stepzsync_staged_server]] (other undeployed server fixes), [[project_stepzsync]], [[reference_stepzsync_firestore_rules]] (if hardened rules deploy, add `match /config/{doc} { allow read: if request.auth != null }`).
