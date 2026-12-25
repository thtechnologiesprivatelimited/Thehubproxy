import 'dart:async';
import 'dart:math';

import 'package:flutter/widgets.dart';
import 'package:google_mobile_ads/google_mobile_ads.dart';

import '../core/analytics.dart';
import '../core/link_router.dart';
import 'ad_ids.dart';

/// Central AdMob controller. Preloads and shows the three full-screen formats —
/// interstitial (full-screen image/video), rewarded, and app-open — and tracks
/// an ad-free window earned by watching a rewarded ad. Banners are separate
/// ([BannerAdBar]); they just consult [adsEnabled].
///
/// A single [_showingFullScreen] guard ensures two full-screen ads never stack,
/// and a global [_minGap] keeps interstitials from firing back-to-back. The
/// ad-free window is in-memory only (a 30-minute perk needn't survive a restart).
class AdsManager {
  AdsManager._();
  static final AdsManager instance = AdsManager._();

  // Minimum spacing between two full-screen ads. Raised 30s → 3min: at 30s an
  // ad could fire every half-minute of ordinary use, which read as "too many
  // ads" and risks a policy strike. Nothing bypasses it any more — the old
  // `showForcedAd` (mandatory ad in front of a video/file open, gap ignored) is
  // gone, along with every slot that fronted a navigation tap. See the AdMob
  // Site Behavior: Navigation strike of 2026-08-11.
  //
  // Both gaps are now VARIABLES seeded with these defaults so the server's ad
  // knobs can move them without a store release — see [applyServerConfig].
  Duration _minGap = const Duration(minutes: 3);
  static const _appOpenMaxAge = Duration(hours: 4);

  // App-open is its own format with its own spacing: without a cap it fires on
  // every single return to the foreground, which for a file app (every share,
  // every camera roll trip) is several ads a minute.
  Duration _appOpenMinGap = const Duration(minutes: 4);
  DateTime? _lastAppOpen;

  /// Server-side kill switch (`ads_enabled` from GET /v1/config). Defaults ON
  /// and FAILS OPEN — a config outage must never zero ad revenue; the knob
  /// exists for the opposite emergency (an AdMob policy strike where serving
  /// must stop NOW, faster than a store review cycle).
  bool _remoteEnabled = true;

  bool _initialized = false;
  DateTime? _lastFullScreen;
  bool _showingFullScreen = false;

  /// Build-time kill switch. Ads are ON by default (production); pass
  /// `--dart-define=DISABLE_ADS=true` to build an ad-free APK for testing. When
  /// true, no ad shows and AdMob is never even initialized.
  static const bool adsDisabled = bool.fromEnvironment('DISABLE_ADS');

  /// Premium users are promised an ad-free experience — kept in sync from the
  /// session (see HomeShell). When true, no ad of any kind shows. Free users see
  /// ads everywhere; there is no way to turn them off short of upgrading.
  bool premium = false;

  InterstitialAd? _interstitial;
  RewardedAd? _rewarded;
  AppOpenAd? _appOpen;

  /// A small POOL of rewarded interstitials (not a single slot) so the channel
  /// pre-roll can chain 2–3 before the video. Kept topped up to [_riPoolMax];
  /// [_riLoading] counts in-flight loads so a refill never over-requests.
  static const _riPoolMax = 3;
  final List<RewardedInterstitialAd> _riPool = [];
  int _riLoading = 0;

  /// Pre-roll ad count range (server-tunable). Founder default: 2–3.
  int _prerollAdMin = 2;
  int _prerollAdMax = 3;

  /// A random count in [_prerollAdMin, _prerollAdMax] for one pre-roll.
  int _prerollAdCount() {
    if (_prerollAdMax <= _prerollAdMin) return _prerollAdMin;
    return _prerollAdMin + _random.nextInt(_prerollAdMax - _prerollAdMin + 1);
  }

  final _random = Random();
  DateTime? _appOpenLoadedAt;

  /// Ads show for everyone except premium users — unless globally disabled
  /// (build-time define or the server kill switch).
  bool get adsEnabled => !adsDisabled && _remoteEnabled && !premium;
  bool get rewardedReady => _rewarded != null;

  /// Apply the server's ad knobs from a GET /v1/config payload. Every field is
  /// optional and falls back to the current value, so a partial or malformed
  /// payload can only ever leave things as they are (fail open).
  ///
  /// Called wherever /v1/config is already being fetched (marketFlagsProvider
  /// on shell mount) — no extra request, and by that point no full-screen ad
  /// has fired yet (app-open needs a 30s pause first).
  void applyServerConfig(Map<String, dynamic> cfg) {
    _remoteEnabled = (cfg['ads_enabled'] as bool?) ?? _remoteEnabled;
    // Floor the remote gap at 60s. The prod row still carries the pre-strike
    // 75s default, and a config value BELOW the remediated 3-minute spacing
    // would silently undo the fix — the knob exists to slow ads down in an
    // emergency, not to speed them past the floor that keeps us compliant.
    final inter = (cfg['ads_interstitial_min_sec'] as num?)?.toInt();
    if (inter != null && inter >= 60) _minGap = Duration(seconds: inter);
    final pre = (cfg['ads_preroll_min_sec'] as num?)?.toInt();
    if (pre != null && pre >= 60) _prerollMinGap = Duration(seconds: pre);
    final appOpen = (cfg['ads_appopen_min_sec'] as num?)?.toInt();
    if (appOpen != null && appOpen > 0) _appOpenMinGap = Duration(seconds: appOpen);
    // How many rewarded interstitials to chain before a channel video. Founder
    // wants 2–3; kept a server knob so it can be dialed to 1 (or 0) instantly
    // if the pending AdMob Site Behavior review escalates — no store release.
    // Clamped to 0..5 and min<=max so a bad config row can't stall the player.
    final adMin = (cfg['ads_preroll_ad_min'] as num?)?.toInt();
    final adMax = (cfg['ads_preroll_ad_max'] as num?)?.toInt();
    if (adMin != null) _prerollAdMin = adMin.clamp(0, 5);
    if (adMax != null) _prerollAdMax = adMax.clamp(0, 5);
    if (_prerollAdMax < _prerollAdMin) _prerollAdMax = _prerollAdMin;
  }

  // Prevents two overlapping rewarded gates from double-running their action.
  bool _rewardedProceeded = false;

  Future<void> init() async {
    if (_initialized || adsDisabled) return; // skip AdMob entirely when disabled
    _initialized = true;
    await _resolveConsent();
    await MobileAds.instance.initialize();
    _loadInterstitial();
    _loadRewarded();
    _refillRewardedInterstitial();
    _loadAppOpen();
  }

  // ── Rewarded interstitial (the channel-video pre-roll) ────────────────────

  /// Tops the pool up to [_riPoolMax] — ONE load in flight at a time.
  /// Sequential, not concurrent: firing three loads of the same unit at once
  /// gets the extras rejected ("ad is already loading"), which left the pool
  /// with a single ad and capped the chain at one (verified on-device). Each
  /// completed load re-invokes this to fetch the next until the pool is full.
  void _refillRewardedInterstitial() {
    if (_riLoading > 0 || _riPool.length >= _riPoolMax) return;
    _loadOneRewardedInterstitial();
  }

  void _loadOneRewardedInterstitial() {
    _riLoading++;
    final started = DateTime.now();
    Telemetry.log('ad.requested', {'placement': 'preload', 'format': 'rewarded_interstitial'});
    RewardedInterstitialAd.load(
      adUnitId: AdIds.rewardedInterstitial,
      request: const AdRequest(),
      rewardedInterstitialAdLoadCallback: RewardedInterstitialAdLoadCallback(
        onAdLoaded: (ad) {
          _riLoading--;
          _riPool.add(ad);
          Telemetry.log('ad.loaded', {
            'placement': 'preload',
            'format': 'rewarded_interstitial',
            'ms': DateTime.now().difference(started).inMilliseconds,
          });
          _refillRewardedInterstitial(); // fetch the next one
        },
        onAdFailedToLoad: (e) {
          _riLoading--;
          Telemetry.log('ad.failed', {
            'placement': 'preload',
            'format': 'rewarded_interstitial',
            'code': e.code,
          });
          // Don't hammer on failure — the next preroll / finish() retries.
        },
      ),
    );
  }

  /// Runs Google's User Messaging Platform before the first ad request.
  ///
  /// The GDPR and US-state messages have been published and "active" in the
  /// AdMob console for months, but nothing in the app ever called the UMP SDK —
  /// and a published message is inert until the app asks for it. So EEA/UK/Swiss
  /// users were being served personalised ads with no consent gathered at all:
  /// a breach of Google's own EU user consent policy (which they enforce by
  /// restricting EEA ad serving) on top of the GDPR exposure.
  ///
  /// UMP decides by itself whether anything needs showing, so this is a no-op
  /// for the ~63% of revenue that comes from India and every other
  /// non-regulated region — it costs them one silent network round trip.
  ///
  /// Deliberately best-effort and time-boxed. Consent must not become a single
  /// point of failure for all ad revenue: if the update fails, the form errors,
  /// or the callback never fires, we fall through and initialise ads anyway.
  /// Google's SDK applies whatever consent state it has, and a user in a
  /// regulated region who never answered simply gets non-personalised ads.
  Future<void> _resolveConsent() async {
    final done = Completer<void>();
    void finish([String status = 'ok', int? code]) {
      Telemetry.log('ads.consent', {'status': status, 'code': ?code});
      if (!done.isCompleted) done.complete();
    }

    try {
      ConsentInformation.instance.requestConsentInfoUpdate(
        ConsentRequestParameters(),
        () async {
          try {
            if (await ConsentInformation.instance.isConsentFormAvailable()) {
              // Shows the form ONLY if the user's region and status require it.
              ConsentForm.loadAndShowConsentFormIfRequired(
                (FormError? e) => e == null ? finish('shown') : finish('form_error', e.errorCode),
              );
              return;
            }
          } catch (_) {/* fall through to finish */}
          finish('not_required');
        },
        (FormError e) => finish('update_error', e.errorCode),
      );
    } catch (_) {
      finish('threw');
    }
    // A stuck consent flow must never cost a whole session's ad revenue.
    await done.future.timeout(const Duration(seconds: 8), onTimeout: () {});
  }

  // ── Telemetry ──────────────────────────────────────────────────────────────
  //
  // AdMob reports revenue per AD UNIT. ByteBox has exactly four units and every
  // placement in the app shares them, so the console can say what the app earned
  // and never which placement earned it — the mid-roll, the share gate and the
  // file-action slot are indistinguishable there. `OnPaidEvent` is the only
  // source of per-impression value, so attaching it here is what makes eCPM per
  // placement, and therefore any decision about which slot to keep, possible at
  // all. (The previous v108 rewrite dropped every ad emitter, which is why the
  // events table showed 7 lifetime `ad.shown` rows while AdMob was serving tens
  // of thousands of impressions a day.)

  /// Attaches the paid-event listener that reports what one impression earned.
  void _watchRevenue(AdWithoutView ad, String placement, String format) {
    ad.onPaidEvent = (_, value, precision, currency) {
      Telemetry.log('ad.revenue', {
        'placement': placement,
        'format': format,
        // AdMob hands back the value in micros of `currency`.
        'micros': (value * 1000000).round(),
        'currency': currency,
        'precision': precision.index,
      });
    };
  }

  FullScreenContentCallback<T> _tracked<T extends AdWithoutView>({
    required String placement,
    required String format,
    required void Function(T ad) onDone,
  }) =>
      FullScreenContentCallback<T>(
        onAdShowedFullScreenContent: (_) =>
            Telemetry.log('ad.shown', {'placement': placement, 'format': format}),
        onAdClicked: (_) =>
            Telemetry.log('ad.clicked', {'placement': placement, 'format': format}),
        onAdDismissedFullScreenContent: onDone,
        onAdFailedToShowFullScreenContent: (ad, err) {
          Telemetry.log('ad.failed', {
            'placement': placement,
            'format': format,
            'code': err.code,
          });
          onDone(ad);
        },
      );

  // ── Interstitial (full-screen) ─────────────────────────────────────────────
  void _loadInterstitial() {
    final started = DateTime.now();
    Telemetry.log('ad.requested', {'placement': 'preload', 'format': 'interstitial'});
    InterstitialAd.load(
      adUnitId: AdIds.interstitial,
      request: const AdRequest(),
      adLoadCallback: InterstitialAdLoadCallback(
        onAdLoaded: (ad) {
          _interstitial = ad;
          Telemetry.log('ad.loaded', {
            'placement': 'preload',
            'format': 'interstitial',
            'ms': DateTime.now().difference(started).inMilliseconds,
          });
        },
        onAdFailedToLoad: (e) {
          _interstitial = null;
          Telemetry.log('ad.failed',
              {'placement': 'preload', 'format': 'interstitial', 'code': e.code});
        },
      ),
    );
  }

  /// Shows an interstitial if ads are on, none is already showing, and the global
  /// min-gap has elapsed. Cheap no-op otherwise. Returns whether it showed.
  /// [onDismiss] fires only when an ad actually showed and was dismissed (used by
  /// the player to resume playback after a mid-roll).
  /// [minGap] overrides the global spacing for one slot. Used by the chat-dwell
  /// ad, which is meant to fire ~30s into a chat and again when you come back —
  /// the default 3min spacing would swallow that.
  bool maybeShowInterstitial({
    void Function()? onDismiss,
    Duration? minGap,
    String placement = 'unknown',
  }) {
    if (!adsEnabled || _showingFullScreen || _prerollArming) return false;
    // Timer-driven slots (chat/channel dwell, upload-complete) can fire while
    // the app is in the background; an ad shown then greets the user on their
    // next unlock with no context.
    if (WidgetsBinding.instance.lifecycleState != AppLifecycleState.resumed) {
      return false;
    }
    final ad = _interstitial;
    if (ad == null) {
      _loadInterstitial();
      return false;
    }
    final now = DateTime.now();
    if (_lastFullScreen != null && now.difference(_lastFullScreen!) < (minGap ?? _minGap)) return false;
    _interstitial = null;
    _showingFullScreen = true;
    _lastFullScreen = now;
    _watchRevenue(ad, placement, 'interstitial');
    ad.fullScreenContentCallback = _tracked<InterstitialAd>(
      placement: placement,
      format: 'interstitial',
      onDone: (ad) {
        _showingFullScreen = false;
        ad.dispose();
        _loadInterstitial();
        onDismiss?.call();
      },
    );
    ad.show();
    return true;
  }

  // ── Rewarded (grants ad-free time) ─────────────────────────────────────────
  void _loadRewarded() {
    final started = DateTime.now();
    Telemetry.log('ad.requested', {'placement': 'preload', 'format': 'rewarded'});
    RewardedAd.load(
      adUnitId: AdIds.rewarded,
      request: const AdRequest(),
      rewardedAdLoadCallback: RewardedAdLoadCallback(
        onAdLoaded: (ad) {
          _rewarded = ad;
          Telemetry.log('ad.loaded', {
            'placement': 'preload',
            'format': 'rewarded',
            'ms': DateTime.now().difference(started).inMilliseconds,
          });
        },
        onAdFailedToLoad: (e) {
          _rewarded = null;
          Telemetry.log('ad.failed',
              {'placement': 'preload', 'format': 'rewarded', 'code': e.code});
        },
      ),
    );
  }

  /// TeraBox-style "watch a short video to continue" gate. Shows the rewarded ad
  /// and runs [proceed] exactly once — after the reward is earned, or immediately
  /// if no ad is ready / it's disabled. So the gated action (a download) always
  /// happens; the ad just fronts it when available. Never blocks for premium.
  ///
  /// Call it through `showRewardedOptIn` (lib/ads/rewarded_gate.dart), not
  /// directly: policy requires the user to be offered the ad and able to
  /// decline before a rewarded ad starts.
  void showRewardedGate(void Function() proceed, {String placement = 'unknown'}) {
    if (!adsEnabled) {
      proceed();
      return;
    }
    final ad = _rewarded;
    if (ad == null || _showingFullScreen) {
      _loadRewarded();
      proceed();
      return;
    }
    _rewarded = null;
    _showingFullScreen = true;
    // Rewarded ads MUST participate in the global full-screen spacing. Without
    // this stamp (audit, 2026-08-14) a rewarded ad left _lastFullScreen
    // untouched, so an interstitial or app-open could fire the instant the
    // rewarded closed — the back-to-back chain AdMob cites under Site
    // Behavior. Every full-screen format now stamps the same clock.
    _lastFullScreen = DateTime.now();
    _rewardedProceeded = false;
    void once() {
      if (_rewardedProceeded) return;
      _rewardedProceeded = true;
      proceed();
    }

    _watchRevenue(ad, placement, 'rewarded');
    ad.fullScreenContentCallback = _tracked<RewardedAd>(
      placement: placement,
      format: 'rewarded',
      onDone: (ad) {
        _showingFullScreen = false;
        ad.dispose();
        _loadRewarded();
        once(); // proceed even if the user closed the ad before the reward
      },
    );
    // NOTE: proceed runs in onDone (dismissal), NOT here. onUserEarnedReward
    // fires while the ad is still covering the screen, and running the gated
    // action then meant a video started playing AUDIBLY BEHIND the ad
    // (founder repro, 2026-08-14). The reward callback now only logs.
    ad.show(onUserEarnedReward: (_, reward) {
      Telemetry.log('ad.rewarded', {
        'placement': placement,
        'format': 'rewarded',
        'amount': reward.amount,
      });
    });
  }

  // ── Channel video pre-roll ─────────────────────────────────────────────────
  DateTime? _lastPreroll;

  /// Frequency floor for the channel pre-roll only. Seeded at ZERO
  /// (founder-directed, 2026-08-14): EVERY video open runs the ad chain,
  /// including the Up-Next auto-advance from one video into the next — a
  /// per-video ad wall is the channel monetization model. The 20s
  /// since-last-fullscreen guard below still stops a literal instant re-fire
  /// on top of another slot's ad. Server-tunable via `ads_preroll_min_sec`
  /// (min 60s when set) so a real gap can be restored WITHOUT a store release
  /// if the pending AdMob Site Behavior review demands it.
  Duration _prerollMinGap = Duration.zero;

  /// Auto pre-roll for channel videos: chains a random 2–3 rewarded
  /// interstitials (server-tunable via [_prerollAdMin]/[_prerollAdMax]) and
  /// calls [onReady] strictly AFTER the LAST ad leaves the screen — never
  /// while one is showing — so the player can't start behind an ad. No opt-in
  /// dialog: Google draws each rewarded-interstitial's own intro + skip.
  ///
  /// The count is bounded by how many actually preloaded, so it never stalls
  /// waiting for fill: a cold start with one ad ready shows one; a warm pool
  /// shows the full 2–3. If nothing is preloaded, it loads one on demand
  /// (bounded ~3s) and falls back to a plain interstitial; only a genuine
  /// no-fill lets the video through ad-free (content is never held hostage on
  /// AdMob's fill).
  ///
  /// NOTE ON POLICY: back-to-back full-screen ads are the "consecutive
  /// interstitials" pattern behind the 2026-08-11 Site Behavior strike, still
  /// under review. This chain is a deliberate, founder-directed revenue choice
  /// (2026-08-14) made with that risk stated; the server knob exists so it can
  /// be cut to 1 the moment the review needs it, without a store release.
  /// True while a pre-roll is fetching an ad. Distinct from
  /// [_showingFullScreen]: nothing is on screen yet, but a second tap must not
  /// start its own fetch. Without this latch two taps ~500ms apart both cleared
  /// the entry gates, both waited, and then either chained two interstitials or
  /// let the loser fall through as "no fill" and start the video BEHIND the
  /// first ad (pre-ship review, 2026-08-14 — the same defect fixed for rewarded
  /// earlier that day, and the shape behind the Site Behavior strike).
  bool _prerollArming = false;

  Future<void> showVideoPreroll({
    required void Function() onReady,
    String placement = 'channel_preroll',
  }) async {
    // Ads off for this user/build → straight to the content.
    if (!adsEnabled) {
      onReady();
      return;
    }
    // A tap while the first one is still being serviced is a DUPLICATE, not a
    // second request: drop it entirely. Fulfilling it would open the player
    // while the ad is still on screen (the "video plays behind the ad" bug).
    if (_showingFullScreen || _prerollArming) return;
    // Never launch a full-screen ad while the app is backgrounded — the user
    // sees it on their next unlock, out of context, which is its own policy
    // hazard.
    if (WidgetsBinding.instance.lifecycleState != AppLifecycleState.resumed) {
      onReady();
      return;
    }
    final now = DateTime.now();
    if (_lastPreroll != null && now.difference(_lastPreroll!) < _prerollMinGap) {
      onReady();
      return;
    }
    // Never fire right on the heels of another full-screen slot (app-open,
    // chat-dwell) — back-to-back full-screens read as one ad chained into
    // the next.
    if (_lastFullScreen != null &&
        now.difference(_lastFullScreen!) < const Duration(seconds: 20)) {
      onReady();
      return;
    }
    // Rewarded interstitials FIRST, chained: same auto-play UX as a plain
    // interstitial (Google draws each one's intro + skip; we show no dialog),
    // at rewarded-tier eCPM — roughly 3.6x interstitial on this app's numbers.
    // If the pool is cold, load ONE on demand (bounded) so the very first
    // channel tap still gets an ad instead of a free pass.
    if (_riPool.isEmpty) {
      _prerollArming = true;
      try {
        _refillRewardedInterstitial();
        for (var i = 0; i < 10 && _riPool.isEmpty; i++) {
          await Future<void>.delayed(const Duration(milliseconds: 300));
        }
      } finally {
        _prerollArming = false;
      }
      // The wait may have let another slot take the screen — re-gate.
      if (_showingFullScreen) {
        onReady();
        return;
      }
    }
    if (_riPool.isNotEmpty) {
      _showingFullScreen = true;
      final at = DateTime.now();
      _lastFullScreen = at;
      _lastPreroll = at;
      var done = false;
      void finish() {
        if (done) return;
        done = true;
        _showingFullScreen = false;
        // Refill whatever the chain drained, ready for the next video.
        _refillRewardedInterstitial();
        onReady();
      }

      // Show a random 2–3, bounded by what's pooled. onReady fires only from
      // finish(), which the chain calls once, AFTER the last ad dismisses.
      _playRewardedInterstitialChain(placement, _prerollAdCount(), finish);
      return;
    }
    // No rewarded-interstitial fill at all — fall back to a single plain
    // interstitial for this play so the tap still monetizes.
    var ad = _interstitial;
    if (ad == null) {
      _prerollArming = true;
      try {
        _loadInterstitial();
        for (var i = 0; i < 10 && _interstitial == null; i++) {
          await Future<void>.delayed(const Duration(milliseconds: 300));
        }
        ad = _interstitial;
      } finally {
        _prerollArming = false;
      }
      // Up to 3s passed: everything checked at entry may have changed (another
      // slot could have taken the screen). Re-gate before showing OR before
      // releasing the content — the no-fill path is exactly how a video ended
      // up playing under someone else's ad.
      if (_showingFullScreen) {
        onReady();
        return;
      }
      if (ad == null) {
        Telemetry.log('ad.skipped',
            {'placement': placement, 'format': 'interstitial', 'reason': 'no_fill'});
        onReady();
        return;
      }
    }
    _interstitial = null;
    _showingFullScreen = true;
    final shownAt = DateTime.now();
    _lastFullScreen = shownAt;
    _lastPreroll = shownAt;
    _watchRevenue(ad, placement, 'interstitial');
    // onReady must run EXACTLY once. _tracked routes both dismissal and
    // failure-to-show into onDone, but a defensive latch keeps a double
    // callback from pushing two player routes.
    var released = false;
    void release() {
      if (released) return;
      released = true;
      onReady();
    }

    ad.fullScreenContentCallback = _tracked<InterstitialAd>(
      placement: placement,
      format: 'interstitial',
      onDone: (ad) {
        _showingFullScreen = false;
        ad.dispose();
        _loadInterstitial();
        release();
      },
    );
    ad.show();
  }

  /// Plays up to [remaining] rewarded interstitials back-to-back from the pool,
  /// then calls [finish] exactly once after the LAST one dismisses. The caller
  /// holds [_showingFullScreen] true for the whole chain, so nothing else can
  /// grab the screen and the video can't start until the sequence ends.
  ///
  /// Stops early only when the target is met or the pool runs dry — it never
  /// WAITS mid-chain (a load stall would be a long black screen between ads);
  /// the pre-roll's initial top-up already guaranteed at least one, and the
  /// warm pool ([_riPoolMax] = 3) covers the 2–3 target in steady state.
  ///
  /// NO lifecycle guard here, deliberately: this runs from the PREVIOUS ad's
  /// dismissal, at which instant the Flutter activity is still resuming from
  /// the ad's own activity and reads as `inactive` — guarding on `resumed`
  /// killed the chain after exactly one ad (verified on-device 2026-08-14).
  /// The backgrounded check belongs at showVideoPreroll's entry, before the
  /// first ad; a dismissal always means the user is present for the next.
  void _playRewardedInterstitialChain(
      String placement, int remaining, void Function() finish) {
    if (remaining <= 0 || _riPool.isEmpty) {
      finish();
      return;
    }
    final ri = _riPool.removeAt(0);
    _watchRevenue(ri, placement, 'rewarded_interstitial');
    ri.fullScreenContentCallback = _tracked<RewardedInterstitialAd>(
      placement: placement,
      format: 'rewarded_interstitial',
      onDone: (ad) {
        ad.dispose();
        // DEFER the next show. Calling show() synchronously inside a dismissal
        // callback fails ("ad not ready") because the previous ad's activity
        // is still tearing down — that capped the chain at one ad on-device.
        // A short delay lets it finish and our activity resume; _showingFullScreen
        // stays true across the gap so the player still can't slip in.
        //
        // NO lifecycle guard here: right after an ad-activity dismissal the
        // Flutter activity has NOT yet flipped back to `resumed`, so guarding
        // on it aborted the chain after one ad (verified on-device). If the
        // user truly backgrounded, the next ri.show() simply fails-to-show and
        // _tracked routes that into onDone → the chain ends cleanly anyway.
        Future<void>.delayed(const Duration(milliseconds: 450), () {
          _playRewardedInterstitialChain(placement, remaining - 1, finish);
        });
      },
    );
    // Reward fires while the ad still covers the screen — log only; releasing
    // the video here is what let it play behind the ad.
    ri.show(onUserEarnedReward: (_, reward) {
      Telemetry.log('ad.rewarded', {
        'placement': placement,
        'format': 'rewarded_interstitial',
        'amount': reward.amount,
        'remaining': remaining,
      });
    });
  }

  // ── App-open (resume from background) ──────────────────────────────────────
  void _loadAppOpen() {
    final started = DateTime.now();
    Telemetry.log('ad.requested', {'placement': 'preload', 'format': 'app_open'});
    AppOpenAd.load(
      adUnitId: AdIds.appOpen,
      request: const AdRequest(),
      adLoadCallback: AppOpenAdLoadCallback(
        onAdLoaded: (ad) {
          _appOpen = ad;
          _appOpenLoadedAt = DateTime.now();
          Telemetry.log('ad.loaded', {
            'placement': 'preload',
            'format': 'app_open',
            'ms': DateTime.now().difference(started).inMilliseconds,
          });
        },
        onAdFailedToLoad: (e) {
          _appOpen = null;
          Telemetry.log('ad.failed',
              {'placement': 'preload', 'format': 'app_open', 'code': e.code});
        },
      ),
    );
  }

  /// Shows the app-open ad if it's loaded, still fresh, ads are on, and nothing
  /// else is showing. Called when the app returns to the foreground.
  void showAppOpenIfAvailable({String placement = 'app_resume'}) {
    if (!adsEnabled || _showingFullScreen || _prerollArming) return;
    // A notification tap that just landed the user on specific content must
    // not be greeted by a full-screen ad seconds later.
    final dl = AppLinkRouter.lastOpenedAt;
    if (dl != null && DateTime.now().difference(dl) < const Duration(seconds: 30)) {
      return;
    }
    final now = DateTime.now();
    if (_lastAppOpen != null && now.difference(_lastAppOpen!) < _appOpenMinGap) return;
    // An app-open right behind another full-screen ad reads as one ad chained
    // into the next, so the interstitial gap gates this format too.
    if (_lastFullScreen != null && now.difference(_lastFullScreen!) < _minGap) return;
    final ad = _appOpen;
    final loadedAt = _appOpenLoadedAt;
    if (ad == null || loadedAt == null || now.difference(loadedAt) > _appOpenMaxAge) {
      _loadAppOpen();
      return;
    }
    _appOpen = null;
    _showingFullScreen = true;
    _lastAppOpen = now;
    _lastFullScreen = now;
    _watchRevenue(ad, placement, 'app_open');
    ad.fullScreenContentCallback = _tracked<AppOpenAd>(
      placement: placement,
      format: 'app_open',
      onDone: (ad) {
        _showingFullScreen = false;
        ad.dispose();
        _loadAppOpen();
      },
    );
    ad.show();
  }
}
