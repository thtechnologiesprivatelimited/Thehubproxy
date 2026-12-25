---
name: reference_stepzsync_ios_versioning
description: StepzSync iOS version gotcha — App Store rejects CFBundleShortVersionString from a stale Generated.xcconfig
metadata: 
  node_type: memory
  type: reference
  originSessionId: 6092b142-a211-4780-828f-5bee52ecfc41
---

StepzSync (`~/Development/stepzsync`) iOS `Runner/Info.plist` uses `CFBundleShortVersionString = $(FLUTTER_BUILD_NAME)` and `CFBundleVersion = $(FLUTTER_BUILD_NUMBER)`, which resolve from `ios/Flutter/Generated.xcconfig`. The pbxproj `MARKETING_VERSION` (1.4.0 for Runner) is NOT the version source — ignore it.

**Gotcha:** `Generated.xcconfig` is only refreshed by a flutter iOS command (`flutter build ios/ipa`, `flutter run`, or the Xcode flutter build phase). Bumping `pubspec.yaml` + running only Android builds (`flutter build appbundle`) / `flutter test` / `pod install` leaves `FLUTTER_BUILD_NAME`/`NUMBER` STALE. An Xcode archive against a stale config ships the old version → App Store Connect rejects: error 90062 "CFBundleShortVersionString must be higher than previously approved" + 90186 "train version X is closed."

**Fix:** after any version bump, before an iOS archive run `flutter build ios --config-only --release` (regenerates Generated.xcconfig from pubspec; no compile, no signing needed) and confirm `grep FLUTTER_BUILD ios/Flutter/Generated.xcconfig` matches pubspec. Then re-archive (do NOT re-upload the old IPA). Last approved iOS train was 6.0.2; 2026-06 builds are 6.0.4+103. iOS dev team `F7KVCCY935`. Bundle id `com.health.stepzsync.stepzsync`. App has a watchOS companion, so `flutter build ios` (full) needs a device id — use `--config-only` to just sync the version. See [[reference_stepzsync_tutorial_overhaul]].
