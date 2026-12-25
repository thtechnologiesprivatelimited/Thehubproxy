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
}
