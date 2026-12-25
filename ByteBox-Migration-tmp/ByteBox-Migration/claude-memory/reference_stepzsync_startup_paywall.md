---
name: reference_stepzsync_startup_paywall
description: "StepzSync home-startup 'black bottom sheet' was the launch paywall's own translucent barrier — diagnosis + fix"
metadata: 
  node_type: memory
  type: reference
  originSessionId: 4fd7e376-eebb-4a0c-a752-8a800089277d
---

The reported **"black bottom sheet that won't go away on startup (above the paywall)"** on StepzSync home was NOT a separate sheet. A temporary global `NavigatorObserver` (logged every push/pop with type + barrier + pushedBy stack) proved only **three** routes exist at cold start: splash `MaterialPageRoute /` → `GetPageRoute /Widget` → `GetDialogRoute` (the **paywall**). Zero `showModalBottomSheet`/second dialog. The "black" was the paywall's own `Get.dialog` barrier (`barrierColor=54% black, opaque=false`) showing through during the open/close transition while the heavy fullscreen `Dialog.fullscreen` content painted slowly (JIT debug; matched the earlier `SkFont`/`drawTextBlob` thread-stall backtraces). Largely a **debug-build artifact** — near-invisible in release/AOT.

Ruled out via live logs in that same run: onboarding overlay (user's profile `hasCompletedOnboarding:true` → `startIfNeeded` early-returns; host also hides while any dialog is open), network blocker (`NetworkService._isConnected=true.obs` default + device online → never painted), manual-sync overlay (transparent `Material`), pedometer dialog (iOS no-op), MAIN_NAV `PremiumPurchaseDialog` (Xmas offer **expired Jan 1 2026** → dead), `HealthSyncDialog` (its `Showing health sync dialog...` print is **stale** — the actual `.show()` was removed).

**Fix (2026-06-21, client, UNCOMMITTED on `feature/server-authoritative-positioning`):** chose "both" —
1. **Stopped cold-start auto-show**: `homepage_screen.dart` gates the show block behind `static bool _autoShowPaywallOnColdStart = false` (mutable static, not `const`, to avoid a `dead_code` warning). Paywall stays reachable from its real entry points: `free_tier_gate.dart` (3×), `action_buttons_grid_widget.dart` (2×, locked tiles), `race_gate_service.dart`.
2. **Clean barrier**: `PaywallDialog.show` now passes `barrierColor: Colors.transparent` + `transitionDuration: 200ms` so the dark scrim never flashes (the `Dialog.fullscreen` is opaque white and covers everything once painted).

**⚠️ CORRECTION (same day):** disabling the cold-start paywall did NOT stop the black sheet — it returned with the paywall provably gone (no `🔒 Showing paywall dialog` log). So the paywall was a SEPARATE issue (still worth fixing). The real **"black bottom sheet"** is a **native iOS modal page-sheet** — that's why the Flutter `NavigatorObserver` never caught it.

**✅ ROOT CAUSE CONFIRMED (native AppDelegate top-VC logger):** the sheet is **`HKHealthPrivacyHostAuthorizationViewController`** — the **iOS HealthKit authorization sheet**. It's rendered out-of-process by the system Health app ("PrivacyHost"), so it appears **black/empty while its content loads over XPC** (matches the dark screenshot). It showed on EVERY cold start because the app called `requestAuthorization` every launch from BOTH `step_tracking_service.dart:188` and `homepage_data_service.dart:1648` — and on iOS read-permission status is never reported back (privacy), so `hasPermissions()` always reads false → the `health` plugin always re-presents. Making HealthKit read-only earlier changed the requested type set, which is why it started surfacing.

**FIX (iOS, client, UNCOMMITTED):** trust the persisted grant flag instead of re-prompting. `health_sync_service.dart`: (1) `init()` — if `!hasPerms && Platform.isIOS && hasHealthPermissionsGranted` → treat as granted; (2) `requestPermissions()` — early-return `true` (no sheet) when `Platform.isIOS && hasHealthPermissionsGranted`. Data reads never present the sheet, so this fully suppresses it after the first-ever grant. New users still get exactly one prompt (flag false → request → flag set). Android unchanged. Temp AppDelegate diagnostic removed. `flutter analyze` clean.

Temporary Flutter instrumentation removed (route logger file deleted, `navigatorObservers` reverted, 💳/🌐/🔘/💎 prints stripped). `flutter analyze` clean. Client-only — no functions/deploy. See [[reference_stepzsync_race_stats_batch]], [[project_stepzsync]].
