import 'dart:io';

import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';

/// Android notification channels, and the foreground display path.
///
/// ## Why this file exists
///
/// The server has been sending `AndroidNotification.ChannelID = "posts"` with
/// high priority for months, but **no build ever created that channel**. The
/// only channel the app declared was `bytebox_uploads` (the upload-progress
/// foreground service), and the manifest carried no
/// `default_notification_channel_id`. Android's behaviour when a push names a
/// channel that does not exist is to drop it into FCM's auto-generated
/// "Miscellaneous" channel — so the high-priority intent never produced a
/// heads-up banner, and, worse, every single ByteBox notification landed in ONE
/// system category. A user drowning in channel posts had exactly one lever:
/// turn off all ByteBox notifications, or uninstall. Measured, they picked
/// uninstall — 57 users had ever muted a channel in-app while roughly a fifth of
/// device tokens came back dead on any given sweep.
///
/// Creating these channels is what turns "mute everything" into "mute the noisy
/// one". It also retroactively fixes every already-deployed server rail, because
/// the ids below are the ids the server has been sending all along.
///
/// ## Second reason: foreground messages were invisible
///
/// FCM does not draw a tray notification while the app is in the foreground; it
/// hands the app a callback and expects it to decide. The old handler was a
/// single `debugPrint`, so a message arriving with the app open did nothing at
/// all. Anything shown here is drawn by us, which is also why these are the only
/// notifications we can group.
class NotificationChannels {
  NotificationChannels._();

  /// New content in a channel the user subscribes to. HIGH so it peeks — this is
  /// the rail the whole product's re-engagement runs on. Matches the id the
  /// server sends from `SendChannelPost`.
  static const posts = AndroidNotificationChannel(
    'posts',
    'New videos and posts',
    description: 'When channels you follow post something new.',
    importance: Importance.high,
  );

  /// Direct messages, replies, mentions and reactions. HIGH because a person is
  /// waiting on the other end, unlike broadcast content.
  static const chat = AndroidNotificationChannel(
    'chat',
    'Messages',
    description: 'Direct messages, replies and mentions.',
    importance: Importance.high,
  );

  /// Contact requests, referrals, comments, marketplace activity. Real but not
  /// urgent, so DEFAULT: it makes a sound without taking over the screen.
  static const social = AndroidNotificationChannel(
    'social',
    'Social and rewards',
    description: 'Contact requests, referrals, comments and coin activity.',
    importance: Importance.defaultImportance,
  );

  /// Storage warnings, password changes, security. LOW because they matter but
  /// never need to interrupt.
  static const account = AndroidNotificationChannel(
    'account',
    'Account and storage',
    description: 'Storage warnings and account security.',
    importance: Importance.low,
  );

  static final FlutterLocalNotificationsPlugin _plugin =
      FlutterLocalNotificationsPlugin();

  static bool _ready = false;

  /// Wires the tap handler for the notifications WE draw.
  ///
  /// ⚠️ The channels themselves are created natively in `MainActivity.onCreate`
  /// (`createNotificationChannels`), NOT here. Two reasons, both learned the hard
  /// way on a release build:
  ///
  /// 1. They must exist before the first push can arrive, which is long before
  ///    the user signs in and this Dart code first runs.
  /// 2. Creating them through the plugin's `resolvePlatformSpecificImplementation`
  ///    silently no-opped — the resolver handed back null, the `?.` swallowed it,
  ///    nothing was logged, and every notification still landed in
  ///    "Miscellaneous". A null-safe call that quietly does nothing is worse than
  ///    a crash here.
  ///
  /// The definitions above still describe the same four channels because the
  /// foreground display path needs their ids, names and importance.
  static Future<void> init({
    required void Function(String? link, {required bool fromTray}) onTap,
  }) async {
    if (_ready || !Platform.isAndroid) return;
    _ready = true;
    try {
      await _plugin.initialize(
        settings: const InitializationSettings(
          android: AndroidInitializationSettings('@mipmap/ic_launcher'),
        ),
        onDidReceiveNotificationResponse: (r) => onTap(r.payload, fromTray: true),
      );
    } catch (e) {
      debugPrint('notification channels: init failed $e');
    }
  }

  /// Asks for POST_NOTIFICATIONS (Android 13+) and reports the outcome.
  ///
  /// Returns null when the platform has nothing to ask (pre-13), so a caller can
  /// tell "declined" apart from "never asked".
  static Future<bool?> requestPermission() async {
    if (!Platform.isAndroid) return null;
    try {
      return await _plugin
          .resolvePlatformSpecificImplementation<
              AndroidFlutterLocalNotificationsPlugin>()
          ?.requestNotificationsPermission();
    } catch (_) {
      return null;
    }
  }

  /// Picks the channel a message belongs to from the deep link the server put in
  /// its data payload. The link is the only routing information a push carries,
  /// and it already encodes the category, so no new server field is needed.
  static AndroidNotificationChannel channelForLink(String? link) {
    final l = (link ?? '').toLowerCase();
    if (l.contains('/chat')) return chat;
    if (l.contains('/channel')) return posts;
    if (l.contains('/wallet') ||
        l.contains('/market') ||
        l.contains('/earn') ||
        l.contains('/requests') ||
        l.contains('/contacts') ||
        l.contains('referral')) {
      return social;
    }
    if (l.contains('/account')) return account;
    return posts;
  }

  /// Draws a notification for a message that arrived while the app was open.
  ///
  /// Grouped by channel so a burst of posts collapses into one expandable stack
  /// instead of N separate rows. The id is derived from the message id rather
  /// than a counter so the same message redelivered cannot draw twice, and the
  /// low 31 bits are kept because Android notification ids are signed ints.
  static Future<void> showForeground(RemoteMessage message) async {
    if (!Platform.isAndroid || !_ready) return;
    final n = message.notification;
    if (n == null) return; // data-only: nothing to draw
    final link = message.data['link'] as String?;
    // The route, when the server ships it: which channel/group this is about.
    // Rendered as the subtext line (the grey line beside the app name), which
    // is exactly where Telegram shows its route. Server rails started sending
    // channel_title / conv_title on 2026-08-13; older payloads just omit the
    // line.
    final route = (message.data['channel_title'] ?? message.data['conv_title']) as String?;
    final ch = channelForLink(link);
    final id = (message.messageId ?? '${n.title}${n.body}').hashCode & 0x7fffffff;
    try {
      await _plugin.show(
        id: id,
        title: n.title,
        body: n.body,
        notificationDetails: NotificationDetails(
          android: AndroidNotificationDetails(
            ch.id,
            ch.name,
            channelDescription: ch.description,
            importance: ch.importance,
            priority: ch.importance == Importance.high
                ? Priority.high
                : Priority.defaultPriority,
            subText: (route != null && route.isNotEmpty && route != n.title) ? route : null,
            groupKey: 'bytebox.${ch.id}',
            styleInformation: BigTextStyleInformation(n.body ?? ''),
          ),
        ),
        payload: link,
      );
      // The summary that makes the groupKey actually DO something: Android only
      // collapses a burst into one expandable stack when a summary notification
      // exists for the group, and none was ever posted — so the groupKey above
      // has been decorative since it shipped. Stable id per system channel, so
      // reposting it is an update, not a new row. Summaries render only when
      // ≥2 children exist; posting unconditionally is the documented pattern.
      await _plugin.show(
        id: 'bytebox.${ch.id}.summary'.hashCode & 0x7fffffff,
        title: ch.name,
        body: '',
        notificationDetails: NotificationDetails(
          android: AndroidNotificationDetails(
            ch.id,
            ch.name,
            channelDescription: ch.description,
            importance: ch.importance,
            priority: ch.importance == Importance.high
                ? Priority.high
                : Priority.defaultPriority,
            groupKey: 'bytebox.${ch.id}',
            setAsGroupSummary: true,
            styleInformation: const InboxStyleInformation([]),
          ),
        ),
        // Tapping the summary has no single destination; the null payload
        // routes to the notification inbox via the tap handler's fallback.
        payload: null,
      );
    } catch (e) {
      debugPrint('notification channels: show failed $e');
    }
  }
}
