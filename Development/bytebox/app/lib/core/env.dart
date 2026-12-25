/// Runtime environment. Override apiBaseUrl with --dart-define=API_BASE_URL=...
/// (e.g. http://10.0.2.2:8080 for a local API from the Android emulator).
///
/// The DEFAULT is production: a `flutter build … --release` with no defines must
/// produce a working store build. v1.0.6(53) shipped with a localhost default and
/// couldn't reach the API at all — never again.
class Env {
  static const apiBaseUrl = String.fromEnvironment(
    'API_BASE_URL',
    defaultValue: 'https://api.byteboxapp.com',
  );

  // MSG91 hosted OTP widget (sendotp_flutter_sdk). These are ByteBox's own
  // MOBILE-enabled widget creds — client-embedded + semi-public (NOT the
  // server-side authkey, which lives only on the API box). Same MSG91 account as
  // the other Netsphere apps; only the widget differs.
  static const msg91WidgetId = String.fromEnvironment(
    'MSG91_WIDGET_ID',
    defaultValue: '366676694769373138393435',
  );
  static const msg91TokenAuth = String.fromEnvironment(
    'MSG91_TOKEN_AUTH',
    defaultValue: '515542THY0A44G6a01e6b6P1',
  );

  // GIPHY API key. Unlike the creds above there is NO default: a Giphy key
  // belongs to whoever's account it is billed and rate-limited against, so
  // baking one in would spend somebody else's quota. Empty means the GIF tab
  // does not appear at all, which is better than a tab that always errors.
  //
  //   flutter build apk --dart-define=GIPHY_API_KEY=...
  static const giphyApiKey = String.fromEnvironment('GIPHY_API_KEY');
  static bool get giphyEnabled => giphyApiKey.isNotEmpty;

  // RevenueCat SDK keys. These are PUBLIC client keys by RevenueCat's design
  // (the secret key lives only on the API box) — same category as the MSG91
  // widget creds above, and safe to commit.
  //
  // The Android default is the real production key for the same reason the API
  // base URL defaults to production: a release build with no dart-defines must
  // work. With an empty default a forgotten define produces a build where the
  // paywall silently never becomes buyable — no crash, no error, no revenue.
  static const rcApiKeyAndroid = String.fromEnvironment(
    'RC_API_KEY_ANDROID',
    defaultValue: 'goog_hDyrsrAKcVHNuyUNYIETjMASTOn',
  );

  // iOS is not wired yet (no App Store products, no RevenueCat iOS app). Empty
  // means PurchasesService reports itself unavailable there, so the paywall
  // keeps its pre-billing behaviour instead of showing a dead Buy button.
  static const rcApiKeyIos = String.fromEnvironment('RC_API_KEY_IOS');
}
