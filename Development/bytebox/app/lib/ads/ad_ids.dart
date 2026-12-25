import 'dart:io';

import 'package:flutter/foundation.dart';

/// AdMob unit ids. The real ids are ByteBox's own **Android** AdMob units,
/// overridable per build with `--dart-define=ADMOB_BANNER=…` etc.
///
/// ## Debug builds must never touch a production unit
///
/// The `kDebugMode` guard below is not a nicety. AdMob treats impressions and
/// clicks from a development device as invalid traffic, and this publisher
/// account (`pub-8659017969922531`) is shared with Unfyltered, Vehicle Duniya
/// and Minzo — so one afternoon of tapping through ads in a debug build risks a
/// serving limit, or a ban, across every one of those apps at once. Only the
/// iOS branch used to switch to test ids, which meant every Android debug
/// session was serving live production units.
///
/// Google's test ids always fill, so debugging ad flows actually gets EASIER
/// this way, not harder. Pass `--dart-define=ADMOB_FORCE_LIVE=true` if a live
/// unit genuinely has to be exercised on a device.
class AdIds {
  // Real production units (Android).
  static const _banner = String.fromEnvironment('ADMOB_BANNER',
      defaultValue: 'ca-app-pub-8659017969922531/1213815798');
  static const _interstitial = String.fromEnvironment('ADMOB_INTERSTITIAL',
      defaultValue: 'ca-app-pub-8659017969922531/5023022696');
  static const _rewarded = String.fromEnvironment('ADMOB_REWARDED',
      defaultValue: 'ca-app-pub-8659017969922531/9725931877');
  static const _appOpen = String.fromEnvironment('ADMOB_APP_OPEN',
      defaultValue: 'ca-app-pub-8659017969922531/8412850207');

  /// Rewarded interstitial — the channel-video pre-roll.
  ///
  /// Unlike plain `rewarded`, this format may auto-play at a natural content
  /// transition with no "watch an ad?" dialog (Google shows its own brief
  /// intro + skip), while still paying rewarded-tier eCPM. That combination is
  /// the whole reason the pre-roll uses it: interstitial UX, rewarded revenue.
  /// Created 2026-08-14 as "ByteBox Channel Video Preroll".
  static const _rewardedInterstitial = String.fromEnvironment(
      'ADMOB_REWARDED_INTERSTITIAL',
      defaultValue: 'ca-app-pub-8659017969922531/2176239173');

  // Google's official test units (iOS, and every debug build).
  static const _testBanner = 'ca-app-pub-3940256099942544/6300978111';
  static const _testInterstitial = 'ca-app-pub-3940256099942544/1033173712';
  static const _testRewarded = 'ca-app-pub-3940256099942544/5224354917';
  static const _testRewardedInterstitial = 'ca-app-pub-3940256099942544/5354046379';
  static const _testAppOpen = 'ca-app-pub-3940256099942544/9257395921';

  static const _forceLive = bool.fromEnvironment('ADMOB_FORCE_LIVE');

  /// True when this build must not serve real ads: iOS has no configured AdMob
  /// app, and a debug build would generate invalid traffic.
  static bool get useTestUnits =>
      !_forceLive && (Platform.isIOS || kDebugMode);

  static String get banner => useTestUnits ? _testBanner : _banner;
  static String get interstitial => useTestUnits ? _testInterstitial : _interstitial;
  static String get rewarded => useTestUnits ? _testRewarded : _rewarded;
  static String get rewardedInterstitial =>
      useTestUnits ? _testRewardedInterstitial : _rewardedInterstitial;
  static String get appOpen => useTestUnits ? _testAppOpen : _appOpen;
}
