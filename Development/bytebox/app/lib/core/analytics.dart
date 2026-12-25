import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'api_client.dart';

final analyticsProvider = Provider<Analytics>((ref) => Analytics(ref));

/// First-party, in-house analytics. Buffers a tiny, whitelisted set of client
/// events and flushes them to our own `/v1/events` endpoint — there is no
/// third-party tracker, honoring the consent screen's "no trackers, ever"
/// promise. Emission is gated on the user having accepted consent, batched to
/// keep it off the hot path, and entirely best-effort: a dropped event never
/// affects the UI. Only events the server can't already derive are recorded
/// here (onboarding drop-off, feature-screen discovery, upgrade intent).
class Analytics {
  Analytics(this._ref);
  final Ref _ref;

  final List<Map<String, dynamic>> _buffer = [];
  Timer? _timer;
  bool? _consent; // cached after first read

  static const _maxBatch = 20;
  static const _flushDelay = Duration(seconds: 3);

  Future<bool> _allowed() async {
    _consent ??=
        (await _ref.read(secureStorageProvider).read(key: 'consent.accepted')) == 'true';
    return _consent!;
  }

  void log(String name, [Map<String, dynamic>? props]) {
    _buffer.add({'name': name, if (props != null) 'props': props});
    if (_buffer.length >= _maxBatch) {
      unawaited(_flush());
      return;
    }
    _timer ??= Timer(_flushDelay, () => unawaited(_flush()));
  }

  Future<void> _flush() async {
    _timer?.cancel();
    _timer = null;
    if (_buffer.isEmpty) return;
    if (!await _allowed()) {
      _buffer.clear();
      return;
    }
    final batch = List<Map<String, dynamic>>.from(_buffer);
    _buffer.clear();
    try {
      await _ref.read(apiClientProvider).trackEvents(batch);
    } catch (_) {
      // Analytics is best-effort: drop on failure rather than retry/grow.
    }
  }

  // ── Convenience emitters (the whitelisted client event set) ───────────────

  /// Onboarding carousel page reached (1-based), or skipped.
  void onboardingViewed(int page, {bool skipped = false}) =>
      log('onboarding.viewed', {'page': page, 'skipped': skipped});

  /// A read-only feature surface was opened (backup | referral | byteai |
  /// search | chat) — measures discovery the server has no other signal for.
  void screenOpened(String screen) => log('screen.opened', {'screen': screen});

  /// Upgrade-intent funnel. [source] is where the paywall was opened from
  /// (home_banner, quick_action, account_banner, byteai, …).
  void pricingViewed(String source) => log('pricing.viewed', {'source': source});
  void pricingPlanSelected(String cycle) =>
      log('pricing.plan_selected', {'cycle': cycle});
  void pricingStartTapped() => log('pricing.start_tapped');

  /// Left the paywall without paying. [furthestStage] = viewed | selected | tapped.
  void pricingDismissed(String furthestStage) =>
      log('pricing.dismissed', {'furthest_stage': furthestStage});

  /// Upload begun via [source] = photo | video | camera | files | folder.
  void uploadStarted(String source) => log('upload.started', {'source': source});

  /// Growth loop.
  void referralShared() => log('referral.shared');
  void referralCodeCopied() => log('referral.code_copied');

  /// A share link was created; [type] = public | password | expiring.
  void shareCreated(String type) => log('share.created', {'type': type});

  // ── Notifications ─────────────────────────────────────────────────────────
  // The push rail was completely unmeasurable before these: nothing recorded a
  // tray open, so open rate could only ever be inferred by joining send
  // timestamps against unrelated activity. [rail] mirrors the server's own
  // label (retention | channel_post | chat | campaign | admin_broadcast).

  /// A tray notification was tapped. [cold] = the app was not running.
  void pushOpened(String? link, {String rail = 'unknown', bool cold = false}) =>
      log('push.opened', {'link': link ?? '', 'rail': rail, 'cold': cold});

  /// A push arrived while the app was foregrounded (we drew it ourselves).
  void pushReceived(String rail) => log('push.received', {'rail': rail});

  /// The POST_NOTIFICATIONS outcome. This is the number that caps every
  /// notification idea in the product: only about a fifth of users had ever
  /// granted it, because it used to be asked cold on the first frame.
  void pushPermission(bool granted) => log('push.permission', {'granted': granted});

  // ── Deep links ────────────────────────────────────────────────────────────
  // [source] = push | os | referrer | inbox. Unhandled links were previously
  // only a debugPrint, so a server that started emitting a link form the client
  // did not know about would silently dead-end with no signal anywhere.

  void deeplinkOpened(String head, String source) =>
      log('deeplink.opened', {'head': head, 'source': source});
  void deeplinkUnhandled(String head, String source) =>
      log('deeplink.unhandled', {'head': head, 'source': source});

  // ── Activation ────────────────────────────────────────────────────────────
  // The two measured levers: users in 2+ channels come back at 64.6% against
  // 15.5% for the single auto-joined one, and users who upload once come back
  // at 45.5% against 16.7%.

  void channelJoined(String source, int total) =>
      log('activation.channel_joined', {'source': source, 'total': total});
  void firstUpload(String source) => log('activation.first_upload', {'source': source});

  /// [action] = shown | tapped | done | dismissed.
  void checklist(String step, String action) =>
      log('activation.checklist', {'step': step, 'action': action});

  void signupCompleted(String method) => log('signup.completed', {'method': method});
  void sessionStart({bool cold = false}) => log('session.start', {'cold': cold});

  // ── Ads ───────────────────────────────────────────────────────────────────
  // AdMob reports revenue per AD UNIT, and all four units are shared across
  // every placement, so the console can say what the app earned but never which
  // placement earned it. OnPaidEvent is the only source of per-impression value.

  void adRequested(String placement, String format) =>
      log('ad.requested', {'placement': placement, 'format': format});
  void adLoaded(String placement, String format, int ms) =>
      log('ad.loaded', {'placement': placement, 'format': format, 'ms': ms});
  void adShown(String placement, String format) =>
      log('ad.shown', {'placement': placement, 'format': format});
  void adClicked(String placement, String format) =>
      log('ad.clicked', {'placement': placement, 'format': format});
  void adRewarded(String placement, String format, num amount) =>
      log('ad.rewarded', {'placement': placement, 'format': format, 'amount': amount});
  void adFailed(String placement, String format, int code) =>
      log('ad.failed', {'placement': placement, 'format': format, 'code': code});
  void adRevenue(String placement, String format, int micros, String currency,
          int precision) =>
      log('ad.revenue', {
        'placement': placement,
        'format': format,
        'micros': micros,
        'currency': currency,
        'precision': precision,
      });
}

/// Global telemetry sink for code that has no `Ref`: the AdMob singleton, the
/// static link router, and the FCM handlers (which can run before any widget
/// exists, or in the background isolate).
///
/// Events logged before [bind] are held in a small buffer and replayed, so the
/// earliest and most interesting moments — cold-start deep links, session start,
/// the very first ad — are not the ones that get dropped. The buffer is capped
/// because an unbound app is a broken app and must not grow memory forever.
class Telemetry {
  Telemetry._();

  static Analytics? _analytics;
  static final List<({String name, Map<String, dynamic>? props})> _pending = [];
  static const _maxPending = 50;

  static void bind(Analytics a) {
    if (identical(_analytics, a)) return;
    _analytics = a;
    for (final e in _pending) {
      a.log(e.name, e.props);
    }
    _pending.clear();
  }

  static void log(String name, [Map<String, dynamic>? props]) {
    final a = _analytics;
    if (a != null) {
      a.log(name, props);
      return;
    }
    if (_pending.length < _maxPending) _pending.add((name: name, props: props));
  }

  /// Typed helpers for the call sites that live outside the widget tree.
  static void pushOpened(String? link, {String rail = 'unknown', bool cold = false}) =>
      log('push.opened', {'link': link ?? '', 'rail': rail, 'cold': cold});
  static void pushReceived(String rail) => log('push.received', {'rail': rail});
  static void pushPermission(bool granted) => log('push.permission', {'granted': granted});
  static void deeplinkOpened(String head, String source) =>
      log('deeplink.opened', {'head': head, 'source': source});
  static void deeplinkUnhandled(String head, String source) =>
      log('deeplink.unhandled', {'head': head, 'source': source});
  static void sessionStart({bool cold = false}) => log('session.start', {'cold': cold});
}
