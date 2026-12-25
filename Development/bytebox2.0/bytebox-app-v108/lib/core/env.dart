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
}
