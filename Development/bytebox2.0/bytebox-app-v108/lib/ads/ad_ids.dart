import 'dart:io';

/// AdMob unit ids. The real ids are ByteBox's own **Android** AdMob units,
/// overridable per build with `--dart-define=ADMOB_BANNER=…` etc. iOS has no
/// configured AdMob app yet (the sideload build is Android-only), so it falls
/// back to Google's official test units — safe, never a policy violation.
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

  // Google's official test units (used on iOS / debug fallback).
  static const _testBanner = 'ca-app-pub-3940256099942544/6300978111';
  static const _testInterstitial = 'ca-app-pub-3940256099942544/1033173712';
  static const _testRewarded = 'ca-app-pub-3940256099942544/5224354917';
  static const _testAppOpen = 'ca-app-pub-3940256099942544/9257395921';

  static String get banner => Platform.isIOS ? _testBanner : _banner;
  static String get interstitial => Platform.isIOS ? _testInterstitial : _interstitial;
  static String get rewarded => Platform.isIOS ? _testRewarded : _rewarded;
  static String get appOpen => Platform.isIOS ? _testAppOpen : _appOpen;
}
