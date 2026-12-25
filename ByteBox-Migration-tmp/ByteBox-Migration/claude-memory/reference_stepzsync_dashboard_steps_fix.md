---
name: reference_stepzsync_dashboard_steps_fix
description: "StepzSync dashboard step inflation fix — Health Connect made read-only, Today/Overall unified to Firebase per-day store"
metadata: 
  node_type: memory
  type: reference
  originSessionId: 4fd7e376-eebb-4a0c-a752-8a800089277d
---

Fix for StepzSync home dashboard showing wildly inflated **Overall Stats** (e.g. day-1 account: 97,616 steps / 76.31 km) while **Today** read a correct ~114. See [[project_stepzsync]], [[reference_stepzsync_staged_server]].

**Root cause:** a self-inflating write-back loop. Every 60s `syncToFirebase` → `_writePedometerStepsToHealth()` wrote pedometer steps **back into Health Connect** with a whole-day time span (`startOfDay→now`), then read its own writes back via `getTotalStepsInInterval`. "Today" was a **frozen** in-memory `_healthKitBaselineSteps + pedometer.incremental` (read once at startup, deliberately not re-fetched); "Overall" re-read the **live, polluted** aggregate every 60s → 850× divergence on the same day. Firebase `daily_steps/{date}` overwrites per date (`.set(merge:true)`), so it was NOT the source.

**The fix (uncommitted, on branch `feature/server-authoritative-positioning`, working tree):**
- **Health Connect / HealthKit is now strictly READ-ONLY.** Removed `writeStepsToHealth` + `writeTodayIncrementalSteps` (health_sync_service) and `_writePedometerStepsToHealth` + the `_finalizeYesterday` write-back (step_tracking_service). Zero `writeHealthData(STEPS)` remain.
- **Single source of truth:** `_loadOverallStatistics` now sums the Firebase per-day store (`getOverallStatisticsFromFirebase`) instead of a live HC range read; `syncToFirebase` re-anchors Today from a clean read (`_reanchorTodayFromHealth`, has a monotonic guard + `force` flag for the migration), overwrites today's doc, THEN recomputes Overall → Today == Overall by construction.
- Period filters (7d/30d/All) in `getStatisticsForFilter` rerouted to `getStatisticsForPeriod` (Firebase) instead of inflated live HC.
- **Per-day 60k biological cap** clamps each day in repo aggregation loops + `_clampTodaySteps` at the HC today reads (keeps Today consistent with Overall).
- **One-time gated migration** `_runStepDataCleanupMigrationIfNeeded()` (prefs key `hc_stepwriteback_cleanup_v1`): `Health().delete(STEPS, profileCreatedAt..now)` (app-scoped — only removes StepzSync's own polluting records), force re-anchor, overwrite today doc + step_summary. Defers (doesn't set flag) if health unavailable.

**Races verified UNAFFECTED** (user's explicit requirement): `race_step_sync_service` keeps its own delta accumulator and explicitly handles `resetSession()` via `if (stepDelta < 0) stepDelta = currentPedometerReading` (line ~1311); reset cadence is unchanged (re-anchor still resets every 60s, just no HC write). Races never read app-written HC records; `getRaceProgressFromStart` reads the live aggregate which is now cleaner. **No race code changed.**

**UPDATE (2026-06-21): Overall + filters now read APPLE HEALTH, bounded to the join date — NOT the Firebase per-day store.** The Firebase Overall undercounted (only app-recorded days), so the 30-day filter (129,450, HealthKit) ended up LARGER than "Overall" (92,571, Firebase) — impossible for a superset. Per Nikhil's call, `_loadOverallStatistics` now reads `_healthSyncService.getHealthDataForDateRange(_profileCreatedAt, now)` (Firebase only as fallback), and `getStatisticsForFilter` clamps every period's start to `_profileCreatedAt` (`rangeStart = max(range.start, _profileCreatedAt)`). Net: Overall == "All time" filter == Health total since joining (~98 days), and Overall ≥ every sub-period. This SUPERSEDES the earlier "Overall+filters → Firebase per-day store" and the "Yesterday filter → UN-clamped HealthKit incl pre-join" notes in [[reference_stepzsync_race_stats_batch]] — filters are now JOIN-BOUNDED (a brand-new account will see only since-join data per period, by design). Minor known cosmetic: 21px RenderFlex overflow in `statistics_card_widget.dart:301` circle on very large numbers (now rarer since All-time is capped to since-join).

`flutter analyze` clean (0 errors; only pre-existing avoid_print info + pre-existing unused-import warnings). **Scope = dashboard only.** NOT YET device-tested (needs physical Android: capture per-source debug log BEFORE to confirm app-authored vs multi-source, then verify Today==Overall ~114 and race accrual across a manual sync + midnight rollover). Out of scope: source-selection on `getRaceProgressFromStart`, historical multi-day backfill. Plan at `~/.claude/plans/check-the-stepzsync-project-fluttering-mochi.md`.
