---
name: reference_stepzsync_feedback_batch
description: "StepzSync 8-item feedback fix batch (notifications/race-widget/steps/distance/calories/results/edit-profile) — implemented, undeployed"
metadata: 
  node_type: memory
  type: project
  originSessionId: 227b80f6-76da-4bda-bf93-5c1acaba2580
---

8-item user-feedback fix batch on [[project_stepzsync]], implemented 2026-06-21 on branch `feature/server-authoritative-positioning` (UNCOMMITTED). flutter analyze = 0 errors on changed files; functions JS `node --check` OK. **Cloud Functions NOT yet deployed; client needs a device build.**

**Key audit correction:** the deep audit's "rank gate never fires" theory for in-race notifs was WRONG — `functions/helpers/rankUpdater.js` writes `rank` only on change and is *designed* to re-trigger `onParticipantUpdated`. Real story: notification triggers are all correctly wired; iOS receives everything, **Android received zero = client FCM token/permission config**, and the "winner" push was dead code.

Fixes:
- **F1 Android FCM (the Android-zero-notifs fix):** `firebase_push_notification_service.dart` — `requestPermissionFromOnboarding` now calls `PermissionService.requestNotificationPermissions()` (permission_handler POST_NOTIFICATIONS) on Android first; `initialize()` now fetches+saves the FCM token on Android regardless of the iOS-shaped `authorizationStatus` gate (token is valid without display permission, so `user_profiles/{uid}.fcmToken` is always populated).
- **F2 winner push (functions):** `raceNotifications.js sendRaceCompletedToAllParticipants` now calls the previously-dead `sendRaceWon` for the rank-1 non-bot finisher.
- **F3 My Race card live:** `races_list_controller.dart` adds per-race live listeners on the user's own participant doc for active/ending joined races (`_myParticipantListeners`/`_syncMyParticipantListeners`/`_onMyParticipantChanged`); `race_card_widget.dart _buildMetricsInfoSection` wrapped in `Obx` re-reading fresh race from `controller.races`. (Root cause was one-time `.get()` + race doc never changing during step submits.)
- **F4 live steps overlay:** `step_tracking_service.dart` — display-only pedometer overlay on the HealthKit baseline (`_todayDisplaySteps`/`_applyLivePedometerOverlay`, `ever(currentStepCount)`), re-anchored every 12s read + at every `resetSession`/midnight; **never persisted**.
- **F5 distance = steps × stride:** dashboard `todayDistance = displaySteps × 0.000762`; `_healthKitBaselineDistance` made steps-derived at ALL health-read sites so Today + Firebase Overall stay consistent (HealthKit's own distance under-reported indoor walking → the "1 km for 4000 steps" complaint). User decision: always steps×stride.
- **F6 calories:** `race_result_screen.dart` + `race_winner_screens_widgets.dart` fall back to `StepConstants.stepsToCalories(steps)` so result "Your Stats" never shows 0 kcal.
- **F7 View Final Results:** `race_result_screen.dart` shows "View Final Results" → `RaceWinnersScreen` for ALL finishers once finalized (status 4/5) — previously gated to isCompleted, so a 3rd/DNF finisher got no CTA. `showWinnerScreen` is true for everyone at status 4/5 so they reach it.
- **F8 Edit Profile discard dialog:** `profile_controller.dart` adds a field-signature dirty flag (`hasUnsavedChanges`, captured on load + after save); `profile_screen.dart _handleBack` pops directly when clean, dialog only on genuine unsaved edits.

Remaining: I deploy functions (`firebase deploy --only functions` to stepzsync-750f9) after user reviews; user device-tests Android 13+/iOS for push delivery, live steps, IAP, GPS. See [[reference_run_ssh_directly]] for the deploy-authorization norm.
