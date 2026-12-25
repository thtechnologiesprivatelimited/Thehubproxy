import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:permission_handler/permission_handler.dart';

import '../../core/analytics.dart';
import '../../core/api_client.dart';
import '../../services/push_service.dart';
import 'push_priming.dart';

/// Where an ask came from. Logged on every step so the conversion of each
/// trigger is measurable and the weak ones can be dropped without guessing.
enum PushAskTrigger {
  appStart,
  channelFollowed,
  uploadDone,
  videoWatched,
  periodic,
}

/// What an ask actually did. Callers need [shown] specifically: an ask that put
/// a sheet on screen must suppress whatever interruption comes next (the
/// app-open ad), and "did the user end up granting" does not answer that.
/// [granted] = permission was already on, NO UI appeared. [converted] = a
/// sheet (and the OS dialog) appeared and the user granted — UI was on screen,
/// so anything queued behind the ask must still stand down. Collapsing the two
/// into one value made the video flow fire the rating prompt straight after
/// the permission dialog — three interruptions at one moment.
enum PushAskOutcome { skipped, shown, converted, granted }

/// Aggressive-but-effective notification permission asking.
///
/// ## The constraint that shapes all of this
///
/// Android shows its permission dialog **once**. Once the user has dismissed or
/// denied it, `requestPermission()` returns denied without drawing anything —
/// so "ask more often" cannot mean "call the OS more often"; those calls are
/// silent no-ops. Reach is currently 24% of active users, and the whole gap
/// lives in that one spent dialog.
///
/// So the volume goes where it actually does something:
///
///  1. **Spend the OS dialog early and at high intent.** It is a one-shot
///     resource; firing it while the user is mid-action (just followed a
///     channel) converts far better than a cold prompt.
///  2. **Repeat the in-app sheet, not the OS call.** The sheet is ours and can
///     be shown many times. It only fires the real dialog when the user says
///     yes, so a decline costs nothing and the dialog stays available.
///  3. **Once the dialog is gone, switch to system settings.** A user who can
///     no longer be prompted is only recoverable through the OS settings page,
///     so that is what the ask becomes — never a dead prompt that does nothing.
///
/// ## Why "is the dialog gone?" is not `isPermanentlyDenied`
///
/// That was the first cut and it is wrong for most of the users this exists to
/// win back. `permission_handler` cannot return `permanentlyDenied` at all below
/// Android 13 — there is no POST_NOTIFICATIONS runtime permission, so a
/// notifications-off user reads as plain `denied` — and on 13+ it decides via a
/// SharedPreferences breadcrumb that only gets written if a status check happens
/// in the narrow window between the first and second denial. Anyone who denied
/// under an earlier build carries no breadcrumb and also reads as plain
/// `denied`. Both groups would have been handed the sheet forever, tapping a CTA
/// that fires an auto-denied request and draws nothing.
///
/// So the real question — *can a dialog still appear?* — is answered
/// empirically: fire the request, and if permission did not change **and**
/// `shouldShowRequestRationale` is false, no dialog was drawn. Record that in
/// [_kNoDialog], which we own, and every later ask routes to settings. Costs one
/// attempt to learn, then self-corrects for good.
class PushAsk {
  PushAsk._();

  /// Only one ask on screen at a time. Two triggers can fire together — follow
  /// a channel from search (action) on the same frame the launch ask (periodic)
  /// resolves — and two stacked modal sheets is a broken screen.
  static bool _asking = false;

  // Sheet path: a dialog is still available, so ask hard.
  static const _sheetCooldown = Duration(hours: 6);
  static const _maxSheets = 6;

  // The cold periodic ask converts at 0% (0/16 in its first live day, against
  // 18% for appStart and 91% OS-grant once a sheet IS accepted) — but every
  // showing still burns one of the six sheet slots. It stays as a safety net
  // for users the action triggers never reach, at a pace that stops it eating
  // the slots the converting moments need.
  static const _periodicCooldown = Duration(hours: 24);

  // Settings path: nothing to prompt, only a nudge toward system settings.
  // Rarer — it asks more of the user and converts worse.
  static const _settingsCooldown = Duration(days: 3);
  static const _maxSettingsNudges = 3;

  static const _kSheets = 'push.ask.sheets';
  static const _kSettings = 'push.ask.settings_nudges';
  static const _kLastAt = 'push.ask.last_at';
  static const _kNoDialog = 'push.ask.no_dialog';

  /// Ask if it is worth asking.
  ///
  /// Safe to call from anywhere, as often as you like — every gate lives in
  /// here, so callers just name the moment and this decides.
  static Future<PushAskOutcome> maybeAsk(
    BuildContext context,
    WidgetRef ref, {
    required PushAskTrigger trigger,
  }) async {
    if (!Platform.isAndroid) return PushAskOutcome.skipped; // no FCM on iOS yet
    if (_asking) return PushAskOutcome.skipped;

    // Touch `ref` before the first await: callers fire this unawaited from
    // screens that may be popped mid-flight, and reading a disposed
    // ConsumerStatefulElement throws.
    final store = ref.read(secureStorageProvider);

    final status = await Permission.notification.status;
    if (status.isGranted) return PushAskOutcome.granted; // nothing to do, ever

    int sheets, nudges;
    DateTime? lastAt;
    bool noDialog;
    try {
      sheets = int.tryParse(await store.read(key: _kSheets) ?? '') ?? 0;
      nudges = int.tryParse(await store.read(key: _kSettings) ?? '') ?? 0;
      lastAt = DateTime.tryParse(await store.read(key: _kLastAt) ?? '');
      noDialog = await store.read(key: _kNoDialog) == '1';
    } catch (_) {
      return PushAskOutcome.skipped; // storage down: never ask on every frame
    }

    // "Settings mode" = no dialog can appear, so the only route is the OS page.
    final spent = noDialog || status.isPermanentlyDenied;
    var cooldown = spent ? _settingsCooldown : _sheetCooldown;
    if (!spent && trigger == PushAskTrigger.periodic) cooldown = _periodicCooldown;
    final used = spent ? nudges : sheets;
    final cap = spent ? _maxSettingsNudges : _maxSheets;

    if (used >= cap) return PushAskOutcome.skipped;
    // Action triggers skip the cooldown — the whole point of asking on a
    // channel follow is that THIS moment is the good one, and a cold periodic
    // ask hours earlier should not be allowed to eat it. The cap still holds.
    final isAction = trigger == PushAskTrigger.channelFollowed ||
        trigger == PushAskTrigger.uploadDone ||
        trigger == PushAskTrigger.videoWatched;
    if (!isAction && lastAt != null && DateTime.now().difference(lastAt) < cooldown) {
      return PushAskOutcome.skipped;
    }
    if (!context.mounted) return PushAskOutcome.skipped;

    _asking = true;
    try {
      Telemetry.log('push.ask', {
        'action': 'shown',
        'trigger': trigger.name,
        'mode': spent ? 'settings' : 'sheet',
        'attempt': used + 1,
      });

      // Persist the attempt BEFORE the sheet goes up. Its future only completes
      // on dismissal, so counting afterwards means a process death while it is
      // on screen loses the attempt — and the cap silently stops holding.
      try {
        await store.write(key: _kLastAt, value: DateTime.now().toIso8601String());
        await store.write(key: spent ? _kSettings : _kSheets, value: '${used + 1}');
      } catch (_) {/* best effort */}

      if (!context.mounted) return PushAskOutcome.skipped;
      final copy = _copyFor(trigger);
      // The +5 GB line shows only while it is true: once the account has
      // claimed, promising it again would be a lie on the very sheet whose
      // whole job is credibility.
      var showBonus = true;
      try {
        showBonus = await store.read(key: 'push.bonus.claimed') != 'true';
      } catch (_) {}
      if (!context.mounted) return PushAskOutcome.skipped;
      final accepted = await showPushPrimingSheet(
        context,
        toSettings: spent,
        title: copy?.$1,
        subtitle: copy?.$2,
        showBonus: showBonus,
      );

      Telemetry.log('push.ask', {
        'action': accepted ? 'accepted' : 'declined',
        'trigger': trigger.name,
        'mode': spent ? 'settings' : 'sheet',
        'attempt': used + 1,
      });

      if (!accepted) return PushAskOutcome.shown;

      if (spent) {
        // No prompt left to fire — hand them to the OS page. Whether they
        // follow through is observed on the next resume, not here.
        await openAppSettings();
        return PushAskOutcome.shown;
      }

      final granted = await requestPushPermission(ref);
      if (granted) return PushAskOutcome.converted;

      // Not granted. Did a dialog actually appear? If the platform will not
      // show a rationale, none was drawn and none ever will be — so stop
      // offering a button that does nothing and switch to settings from here.
      try {
        if (!await Permission.notification.shouldShowRequestRationale) {
          await store.write(key: _kNoDialog, value: '1');
        }
      } catch (_) {/* leave it in sheet mode; next attempt re-checks */}
      return PushAskOutcome.shown;
    } finally {
      _asking = false;
    }
  }

  /// Sheet copy tied to the moment. The generic "Know when something lands"
  /// asks the user to imagine the value; asking right after they RECEIVED the
  /// value only has to name it. Null falls back to the sheet's default copy.
  static (String, String)? _copyFor(PushAskTrigger trigger) {
    switch (trigger) {
      case PushAskTrigger.videoWatched:
        return ('Enjoying the videos?', 'Get a ping the moment new ones land');
      case PushAskTrigger.uploadDone:
        return ('Backed up ✓', 'Get a ping when new videos land');
      case PushAskTrigger.channelFollowed:
        return ('Following! One more thing', "Hear about this channel's new posts");
      case PushAskTrigger.appStart:
      case PushAskTrigger.periodic:
        return null;
    }
  }

  /// User-INITIATED enable — the tap on a "notifications are off" surface.
  ///
  /// No caps, no cooldowns, no priming sheet: the user just expressed the
  /// intent the sheet exists to establish, so putting another sheet (or a
  /// counter) between them and the switch would only lose some of them.
  /// Fires the OS dialog if one can still appear, otherwise opens the app's
  /// system settings page. Returns true when permission is granted by the
  /// time it returns.
  static Future<bool> askNow(BuildContext context, WidgetRef ref) async {
    if (!Platform.isAndroid) return false;
    if (_asking) return false; // an ask is already on screen somewhere
    _asking = true; // maybeAsk respects this, so no sheet can slide up behind the OS dialog
    try {
      final store = ref.read(secureStorageProvider);
      final status = await Permission.notification.status;
      if (status.isGranted) return true;

      var noDialog = false;
      try {
        noDialog = await store.read(key: _kNoDialog) == '1';
      } catch (_) {}

      if (noDialog || status.isPermanentlyDenied) {
        Telemetry.log('push.ask', {'action': 'shown', 'trigger': 'user', 'mode': 'settings', 'attempt': 0});
        await openAppSettings();
        return false; // observed on next resume, not here
      }

      // The dialog MIGHT be available — but for most of this surface's
      // audience (Android ≤12, or denied under an old build with no
      // breadcrumb) the request below draws nothing and auto-denies. That
      // must not become a dead button: detect the no-op via a before/after
      // rationale check and open settings IN THE SAME TAP. First genuine
      // denial flips rationale to true, so real deniers are never bounced
      // into settings against their answer.
      var rationaleBefore = false;
      try {
        rationaleBefore = await Permission.notification.shouldShowRequestRationale;
      } catch (_) {}
      Telemetry.log('push.ask', {'action': 'shown', 'trigger': 'user', 'mode': 'dialog', 'attempt': 0});
      final granted = await requestPushPermission(ref);
      if (!granted) {
        var rationaleAfter = false;
        try {
          rationaleAfter = await Permission.notification.shouldShowRequestRationale;
        } catch (_) {}
        if (!rationaleBefore && !rationaleAfter) {
          // No dialog was drawn — the tap did nothing visible. Settings is
          // the only real switch left; open it now, not on tap two.
          try {
            await store.write(key: _kNoDialog, value: '1');
          } catch (_) {}
          Telemetry.log('push.ask', {'action': 'shown', 'trigger': 'user', 'mode': 'settings', 'attempt': 0});
          await openAppSettings();
          return false;
        }
      }
      Telemetry.log('push.ask', {'action': granted ? 'accepted' : 'declined', 'trigger': 'user', 'mode': 'dialog', 'attempt': 0});
      return granted;
    } finally {
      _asking = false;
    }
  }
}
