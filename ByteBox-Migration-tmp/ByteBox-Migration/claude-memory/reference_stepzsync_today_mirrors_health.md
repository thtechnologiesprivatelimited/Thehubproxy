---
name: reference_stepzsync_today_mirrors_health
description: StepzSync Today dashboard now mirrors Apple Health exactly (no pedometer-on-top); 12s HealthKit refresh
metadata: 
  node_type: memory
  type: reference
  originSessionId: 4fd7e376-eebb-4a0c-a752-8a800089277d
---

Decision + implementation: the home dashboard **Today** card must match the **Apple Health app exactly** (user directive). UNCOMMITTED on `feature/server-authoritative-positioning`. See [[reference_stepzsync_dashboard_steps_fix]], [[reference_stepzsync_race_stats_batch]].

**Audit finding:** the "3,568 steps but 0.04 km / 0 min / 2 cal" inconsistency was an OLD-build (6.0.5+105) artifact — in current code ALL Today metrics (`todaySteps/todayDistance/todayCalories/todayActiveTime`) are written ONLY in `step_tracking_service.dart _updateTodayDisplayInternal` (single atomic setter), so they can't drift apart. The real gap was **app 3,568 vs Health 3,717**: the app showed `HealthKit baseline + iPhone-only pedometer`, and the pedometer (Core Motion) undercounts vs HealthKit's deduped **iPhone + Apple Watch** total.

**Fix (lib/services/step_tracking_service.dart + health_sync_service.dart):**
- `_updateTodayDisplayInternal` now **mirrors HealthKit directly**: `todaySteps = _healthKitBaselineSteps` (NO pedometer added); distance/calories/active-time = the HealthKit baselines (estimate from steps only when Health returns 0).
- New `_refreshTodayDisplay()` on a **12s timer** (`_todayRefreshTimer`, `_setupTodayRefresh`) re-reads HealthKit (`fetchTodaySteps`) and updates the baselines+display, so Today tracks the Health app within ~12s. No pedometer reset / no Firebase write there (the 60s sync owns those) → race-neutral.
- Pedometer listener no longer recomputes the display on every tick; the pedometer keeps running ONLY for races (race_step_sync_service reads its delta) + pedestrian status.
- `_validateDistance` now **trusts HealthKit's distance whenever present** (only estimates from steps when Health has none). The old >50% step-based override is what made the app disagree with Health.
- Active time: floored at steps/100 (Health has no single clean "active time" — Exercise ring ≠ walking).
- Overall stats already = Firebase per-day sum of these Health-mirrored values.

Trade-off the user accepted: the big step number updates every ~12s (mirrors Health) instead of animating per pedometer step. `flutter analyze` 0 errors. **Needs a new build to test** (screenshots were the pre-fix build).
