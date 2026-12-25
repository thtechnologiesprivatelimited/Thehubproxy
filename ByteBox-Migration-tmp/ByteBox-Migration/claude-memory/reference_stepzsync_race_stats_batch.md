---
name: reference_stepzsync_race_stats_batch
description: "StepzSync fixes — active-time stat, race-invite N+1, quick-race bot fill, bots-keep-moving-after-win"
metadata: 
  node_type: memory
  type: reference
  originSessionId: 4fd7e376-eebb-4a0c-a752-8a800089277d
---

Batch of fixes (UNCOMMITTED, branch `feature/server-authoritative-positioning`). See [[reference_stepzsync_dashboard_steps_fix]], [[reference_stepzsync_bots]], [[reference_stepzsync_race_rank_markers]].

**Dashboard stats read (iOS, pre-`355adab` build):** Overall 100,482 vs Today 2,963 = the same write-back inflation (fixed by `355adab`, needs new build). **Active time "3 min" for ~3,000 steps** = the app used Apple's `EXERCISE_TIME` (workout ring), only falling back to a steps estimate when it was exactly 0. **FIXED** in `lib/services/health_sync_service.dart` (3 sites: `_fetchDataForPeriod`, `fetchTodaySteps`, `getHealthDataForDateRange`) — active time is now floored at `steps/100`. Calories 35 = real HealthKit active-energy (low but genuine). Respiratory `--` = no source (needs Apple Watch).

**Race Invites slow (FIXED, load path):** `getReceivedInvites` in `lib/services/race_invite_service.dart` did, per invite, a sequential race-doc `.get()` + `_isParticipant` `.get()` inside `asyncMap` (2N sequential round-trips). Now: cheap synchronous pre-filter, then fan out the reads with `Future.wait` (preserves order). Accept path still has sequential awaits + heavy `joinRaceAsUser` — follow-up (list already removes optimistically).

**Quick race no bots (FIXED, server):** `functions/triggers/quickRaceBotFiller.js` ran once 2s after onCreate and skipped anything `statusId !== 1` — so a race that auto-started during the window got ZERO bots. Now fills inside a `db.runTransaction` (atomic count→fill, no overfill on retry), tolerant of statusId 1/3/6 (not just SCHEDULED). Quick-race size is user-selected (`selectedParticipants`). Client `_scheduleRandomBotFills` (waiting room, 4s-remaining) remains a secondary backup.

**Bots stop after user wins (FIXED, server):** when all REAL participants finished, both finalize paths jumped to COMPLETED(4), but `botUpdateScheduler` only advances `[3,6]` → bots froze. Now both paths (`functions/index.js` all-real-done block + `functions/scheduled/botUpdateScheduler.js` `checkAndFinalizeRace`) **hold the race in ENDING(6)** while unfinished bots remain (bounded by `raceDeadline`, +15min fallback); finalize to 4 only when bots finish or deadline passes. Client already renders bots at status 6 → no client change.

Verified: `flutter analyze` 0 errors; `node --check` OK on all 3 functions. **Client fixes need a new build; server fixes need `firebase deploy --only functions`.** (Functions deployed: `onQuickRaceCreated`, `updateBotPositions`, `onParticipantUpdated` are LIVE on stepzsync-750f9.)

**Follow-up batch (also uncommitted):**
- **"Yesterday" filter = 0 (and historical filters undercounting):** `getStatisticsForFilter` (step_tracking_service.dart) routed non-Today filters to the Firebase per-day store clamped to join date → day-1 account had only today's doc → Yesterday=0. FIXED: non-Today filters now read **HealthKit over the UN-clamped range** (`StepDateUtils.getDateRangeForFilter` + `getHealthDataForDateRange`), Firebase fallback only. Mirrors Apple Health incl. pre-account history.
- **Join request "not received" (diagnosed via LIVE Firestore admin read):** NOT a delivery bug — the recipient doc existed (`type:received`, correct `toUserId`, index deployed). The **private race auto-cancelled** (`minimum_participants_not_met`, statusId 7) at its scheduled start because a *pending* join request doesn't count as a participant; client hides invites for cancelled races. FIXED in `functions/scheduled/raceAutoStarter.js`: a private race (raceTypeId 2) with a **pending invite** is held SCHEDULED instead of cancelled, within a **DYNAMIC grace window** = 50% of lead time (scheduleTime−createdAt), clamped [10,60] min, default 15 (pure helper `functions/lib/raceGrace.js`, 6 unit tests `cancelGraceWindow.test.js`). Scoped to private races only; fail-safe (invite-read error → old cancel); bounded ≤60 min; start path untouched. **COMMITTED `180c17d` + DEPLOYED LIVE** (autoStartScheduledRaces). (Admin Firestore reads work here via ADC + `node` in functions/.)

**Invite "no confusion" UI (committed `180c17d`, client — needs build):** dead-race invites/requests were silently HIDDEN (staleness check) → user thought delivery failed. Now `race_invite_service` keeps **recent (<48h)** cancelled/ended invites annotated with `RaceInviteModel.raceStatusId` (transient) instead of hiding; `race_invites_screen` shows a **disabled** button + reason ("Race cancelled/ended") on the recipient card and a disabled **"Waiting for approval"** on the sender's pending card (`_buildDisabledActionButton`, `unavailableReason`/`isActionable` getters). Also: join requests no longer hidden by the owner-is-participant check.

**Latest commits on `feature/server-authoritative-positioning`:** `355adab` (HC read-only + bots) → `f9ffa9f` (Today mirrors Health, rank/markers, invite perf, quick-race bots, bots-after-win) → `180c17d` (Yesterday filter, private-race grace, invite clarity). Deployed functions: onQuickRaceCreated, updateBotPositions, onParticipantUpdated, autoStartScheduledRaces. Client changes still need a fresh build.
