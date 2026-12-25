---
name: reference-unfyltered-liquid-glass-nav
description: "Why native iOS 26 Liquid Glass bottom nav isn't feasible in Flutter (yet); nav kept as the pre-change cream bar"
metadata: 
  node_type: memory
  type: reference
  originSessionId: 0ceba453-1d98-4996-af8f-07ee231faaa1
---

Unfyltered bottom nav lives in `unfyltered-app/lib/features/home/ui/home_shell.dart` (`HomeNavBar` — a CUSTOM Flutter widget, not a Material/Cupertino tab bar). Nikhil wanted it to match the iOS 26 "liquid glass" floating tab bar from Instagram/WhatsApp/Tinder, including the interactive finger-following drag/morph/open-on-release.

**Verdict (researched 2026-06-22): the genuine NATIVE effect is NOT achievable in a Flutter app. Kept the pre-change nav (commit `eea6741`: cream frosted bar, labels, raised pink radar center button). Native deferred — "integrate later". His rule was: native or nothing (no approximation).**

Why native is out:
- The interactive morph bubble is rendered by Apple's **private API** (`_UILiquidLensView`) — unavailable to ALL third-party devs; even native Swift apps can't draw it.
- The STATIC iOS 26 glass (floating bar, capsule indicator, scroll-shrink) is free on a real `UITabBarController` / SwiftUI `TabView` recompiled with Xcode 26 — but Flutter paints its own pixels via Impeller and does NOT inherit it.
- Flutter team **paused** iOS 26 Cupertino work: flutter/flutter#170310 OPEN / P3 / no milestone; deferred behind Material↔Cupertino decoupling (#101479). Official `cupertino_ui` is v0.0.1 with no Liquid Glass.
- Native-takeover packages (`cupertino_native_better` CNTabBarNative, `adaptive_platform_ui` root mode, `native_liquid_glass`) DO render real OS glass but **re-parent the app** to a native root `UITabBarController` — only one tab hosts live Flutter, navigation leaves Flutter's Navigator, and `adaptive_platform_ui`'s README flags its native-root variant "Do NOT use in production" (broken initState/dispose, Navigator.pop, hot reload, leaks). Would kill the current shared Flutter PageView + Riverpod-across-tabs + email-prompt card + live badges.
- An embedded `UiKitView` native bar over the Flutter PageView can't work: hybrid composition puts the native glass layer ABOVE Flutter; it samples only its own native hierarchy, not the Flutter pixels beneath → blurs an empty backdrop (the whole see-through point dies).
- Shader/BackdropFilter packages (`liquid_glass_renderer`, `cupertino_liquid_glass`, etc.) are pure-Flutter look-alikes ("replicates appearance, not native rendering") — approximations only, which he rejected.

NOTE: even the pre-change `eea6741` bar is itself a SUBTLE frosted-glass (cream @0.72 + BackdropFilter blur 20) — that's how it has always shipped. The thing he disliked was the DARK icon-only glass attempt, not the cream bar. A fully-solid/opaque bar is a ~2-line change (drop the BackdropFilter + raise the cream alpha to 1.0) if ever wanted.

Future path: re-evaluate when flutter#170310 closes with a real milestone (community hints: first-party iOS 26 Cupertino work may start after the May 2026 decoupling, possibly late 2026 — but even then it's Flutter drawing its OWN glass, not the OS private morph). See [[reference_unfyltered_design_system]].

Sources: flutter/flutter#170310; docs.flutter.dev/platform-integration/ios/ios-latest; ryanashcraft.com/ios-26-tab-bar-beef; pub.dev `cupertino_native_better` / `cupertino_liquid_glass`; github berkaycatak/adaptive_platform_ui; Donny Wals "Exploring tab bars on iOS 26".
