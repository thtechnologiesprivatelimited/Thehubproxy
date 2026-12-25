import 'dart:io';

import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/api_client.dart';
import '../features/notifications/notifications_screen.dart';
import '../features/share/share_screen.dart';
import '../main.dart' show navigatorKey;

/// Requests notification permission, obtains the FCM token, registers it with
/// the backend, and keeps it fresh on rotation. Also wires a foreground
/// message listener. Safe to call once the user is signed in.
Future<void> registerPushToken(WidgetRef ref) async {
  // FCM is Android-only for now (iOS push pending APNs); Firebase isn't
  // initialized on iOS, so skip before touching an unconfigured Firebase app.
  if (Platform.isIOS) return;

  final api = ref.read(apiClientProvider);
  final messaging = FirebaseMessaging.instance;
  final platform = Platform.isIOS ? 'ios' : 'android';

  // Foreground messages — system trays don't show these by default.
  FirebaseMessaging.onMessage.listen((RemoteMessage message) {
    debugPrint('FCM foreground message: ${message.messageId}');
  });

  // Tap on a notification while backgrounded → route to its deep link.
  FirebaseMessaging.onMessageOpenedApp.listen(_handleNotificationTap);

  try {
    await messaging.requestPermission();

    // Re-register whenever the token rotates.
    messaging.onTokenRefresh.listen((String token) {
      api.registerDevice(token, platform).catchError((_) {/* best effort */});
    });

    final token = await messaging.getToken();
    if (token != null) {
      await api.registerDevice(token, platform);
    }

    // Cold start from a notification tap (app was terminated).
    final initial = await messaging.getInitialMessage();
    if (initial != null) _handleNotificationTap(initial);
  } catch (e) {
    debugPrint('Push registration failed: $e');
  }
}

/// Routes a tapped notification to its deep link. The admin sends an in-app
/// route in `data['link']`; share links open the share screen, everything else
/// opens the notification inbox (the universal, always-safe target).
void _handleNotificationTap(RemoteMessage message) {
  final link = message.data['link'] as String?;
  final nav = navigatorKey.currentState;
  if (nav == null) return;

  final shareToken = _shareTokenFrom(link);
  if (shareToken != null) {
    nav.push(MaterialPageRoute(builder: (_) => ShareScreen(token: shareToken)));
    return;
  }
  nav.push(MaterialPageRoute(builder: (_) => const NotificationsScreen()));
}

/// Extracts a share token from a `bytebox://share/TOKEN`, `/s/TOKEN` or
/// `/share/TOKEN` link, else null.
String? _shareTokenFrom(String? link) {
  if (link == null || link.isEmpty) return null;
  final uri = Uri.tryParse(link);
  if (uri == null) return null;
  if (uri.scheme == 'bytebox') {
    final segs = [uri.host, ...uri.pathSegments].where((s) => s.isNotEmpty).toList();
    if (segs.length >= 2 && segs[0] == 'share') return segs[1];
  }
  final segs = uri.pathSegments;
  if (segs.length >= 2 && (segs[0] == 's' || segs[0] == 'share')) return segs[1];
  return null;
}
