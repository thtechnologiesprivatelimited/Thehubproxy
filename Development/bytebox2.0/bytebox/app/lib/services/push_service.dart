import 'dart:async';
import 'dart:io';

import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/analytics.dart';
import '../core/api_client.dart';
import '../core/link_router.dart';
import '../features/notifications/notifications_screen.dart';
import '../main.dart' show navigatorKey;
import 'notification_channels.dart';

/// Obtains the FCM token, registers it with the backend, keeps it fresh on
/// rotation, and wires foreground display + tap routing.
///
/// Note this no longer asks for notification permission. That is deliberate and
/// is the single highest-leverage change in the file: permission used to be
/// requested on the first post-frame after the shell mounted, cold, with no
/// context, racing a paywall sheet and a full-screen ad. Only about a fifth of
/// users ever granted it, and push reach is the hard ceiling on every
/// re-engagement idea in the product. The ask now lives behind a priming sheet
/// (see `requestPushPermission`), shown after the user has seen something worth
/// being notified about.
Future<void> registerPushToken(WidgetRef ref) async {
  // FCM is Android-only for now (iOS push pending APNs); Firebase isn't
  // initialized on iOS, so skip before touching an unconfigured Firebase app.
  if (Platform.isIOS) return;
  if (_wired) {
    // The shell remounts whenever the theme flips (its key is derived from the
    // brightness), which used to add a duplicate onMessage /
    // onMessageOpenedApp / onTokenRefresh listener EVERY time, none of them ever
    // cancelled — so a single tap could route two or three times.
    unawaited(_syncToken(ref));
    return;
  }
  _wired = true;

  await NotificationChannels.init(
    onTap: (link, {required bool fromTray}) => _routeTap(link, cold: false),
  );

  // Foreground messages: FCM hands these to the app instead of drawing them, so
  // without this they were invisible. The old handler was a debugPrint.
  FirebaseMessaging.onMessage.listen((RemoteMessage message) {
    Telemetry.pushReceived(_railOf(message));
    unawaited(NotificationChannels.showForeground(message));
  });

  // Tap while backgrounded → route to the deep link.
  FirebaseMessaging.onMessageOpenedApp.listen(
    (m) => _handleNotificationTap(m, cold: false),
  );

  await _syncToken(ref);

  // Cold start from a notification tap (app was terminated). Read last, after
  // the listeners exist, so nothing is missed in between.
  try {
    final initial = await FirebaseMessaging.instance.getInitialMessage();
    if (initial != null) _handleNotificationTap(initial, cold: true);
  } catch (e) {
    debugPrint('Push initial message failed: $e');
  }
}

/// Guards against re-registering the FCM listeners. These live for the process
/// lifetime by design (a push must route whatever screen is showing), so they
/// are never cancelled — but they must also never be added twice.
bool _wired = false;
StreamSubscription<String>? _onTokenRefresh;

/// Registers the current token and keeps it fresh. Split out so a re-entry
/// (theme flip, re-login) refreshes registration without stacking listeners.
Future<void> _syncToken(WidgetRef ref) async {
  final api = ref.read(apiClientProvider);
  final messaging = FirebaseMessaging.instance;
  try {
    _onTokenRefresh ??= messaging.onTokenRefresh.listen((String token) {
      api.registerDevice(token, 'android').catchError((_) {/* best effort */});
    });
    final token = await messaging.getToken();
    if (token != null) await api.registerDevice(token, 'android');
  } catch (e) {
    debugPrint('Push registration failed: $e');
  }
}

/// Whether the OS already allows notifications, without prompting.
///
/// `getNotificationSettings` never shows a dialog, so this is safe to call on
/// every launch to decide whether the priming sheet is even worth showing.
Future<bool> hasPushPermission() async {
  if (Platform.isIOS) return false;
  try {
    final s = await FirebaseMessaging.instance.getNotificationSettings();
    return s.authorizationStatus == AuthorizationStatus.authorized ||
        s.authorizationStatus == AuthorizationStatus.provisional;
  } catch (_) {
    return false;
  }
}

/// Asks for POST_NOTIFICATIONS and records the outcome.
///
/// Call this from a priming moment, never cold. Returns true if the user now
/// allows notifications. Safe to call more than once: Android only shows the
/// system dialog once, and after that this just reports the standing answer.
Future<bool> requestPushPermission(WidgetRef ref) async {
  if (Platform.isIOS) return false;
  var granted = false;
  try {
    final settings = await FirebaseMessaging.instance.requestPermission();
    granted = settings.authorizationStatus == AuthorizationStatus.authorized ||
        settings.authorizationStatus == AuthorizationStatus.provisional;
  } catch (e) {
    debugPrint('Push permission request failed: $e');
  }
  Telemetry.pushPermission(granted);
  if (granted) {
    await _syncToken(ref);
    unawaited(_claimPushBonus(ref));
  }
  return granted;
}

/// Claims the one-time +5 GB opt-in bonus after a real grant. The reward
/// arrives as a push — the first notification the user receives is the bonus
/// landing, which is the feature proving itself. The local flag only gates the
/// promo COPY on the ask surfaces; the server's primary key is the actual
/// once-only guarantee, so losing the flag (reinstall) can never double-pay.
Future<void> _claimPushBonus(WidgetRef ref) async {
  try {
    final ok = await ref.read(apiClientProvider).claimPushBonus();
    if (ok) {
      await ref.read(secureStorageProvider).write(key: 'push.bonus.claimed', value: 'true');
    }
  } catch (_) {/* next grant path retries; the server stays idempotent */}
}

/// Best guess at which server rail sent a message, for open-rate attribution.
/// The server stamps `type` on the retention sweep and `channel_id` on content
/// fan-out; everything else is inferred from the link, which always encodes the
/// category.
String _railOf(RemoteMessage m) {
  if (m.data['type'] == 'retention') return 'retention';
  if (m.data['channel_id'] != null) return 'channel_post';
  final link = (m.data['link'] as String? ?? '').toLowerCase();
  if (link.contains('/chat')) return 'chat';
  if (link.contains('/channel')) return 'channel_post';
  if (link.isEmpty) return 'unknown';
  return 'notify';
}

void _handleNotificationTap(RemoteMessage message, {required bool cold}) {
  final link = message.data['link'] as String?;
  Telemetry.pushOpened(link, rail: _railOf(message), cold: cold);
  _routeTap(link, cold: cold);
}

/// Routes a tapped notification through the SAME parser the in-app inbox and the
/// OS deep-link handler use ([AppLinkRouter]), so one link can never mean three
/// different things depending on where it was tapped.
///
/// Routing is deliberately not gated on the Navigator already existing: a tap on
/// a killed app arrives before the first frame, and the router retries across
/// frames instead of dropping the route.
void _routeTap(String? link, {required bool cold}) {
  if (AppLinkRouter.open(link, source: 'push')) return;
  // Unrecognised link: the inbox is the universal safe target. It also needs the
  // retry, because on a cold start the Navigator does not exist yet and the old
  // code returned early here and lost the tap entirely.
  _pushInbox();
}

void _pushInbox([int attempt = 0]) {
  final nav = navigatorKey.currentState;
  if (nav == null) {
    if (attempt >= 10) return;
    WidgetsBinding.instance.addPostFrameCallback((_) => _pushInbox(attempt + 1));
    return;
  }
  nav.push(MaterialPageRoute(builder: (_) => const NotificationsScreen()));
}
