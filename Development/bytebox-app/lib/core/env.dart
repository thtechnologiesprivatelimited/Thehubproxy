/// Runtime environment. Override apiBaseUrl with --dart-define=API_BASE_URL=...
/// Android emulators reach the host via 10.0.2.2; iOS simulators use localhost.
class Env {
  static const apiBaseUrl = String.fromEnvironment(
    'API_BASE_URL',
    defaultValue: 'http://localhost:8080',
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
