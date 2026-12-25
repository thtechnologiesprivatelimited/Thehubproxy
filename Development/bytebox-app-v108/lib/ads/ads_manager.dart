import 'package:google_mobile_ads/google_mobile_ads.dart';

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
  // ads" and risks a policy strike. Note [showForcedAd] deliberately bypasses
  // this (video open is a mandatory slot), so opening a video still always shows
  // an ad — this gap only throttles the opportunistic slots.
  static const _minGap = Duration(minutes: 3);
  static const _appOpenMaxAge = Duration(hours: 4);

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
  DateTime? _appOpenLoadedAt;

  /// Ads show for everyone except premium users — unless globally disabled.
  bool get adsEnabled => !adsDisabled && !premium;
  bool get rewardedReady => _rewarded != null;

  // Prevents two overlapping rewarded gates from double-running their action.
  bool _rewardedProceeded = false;

  Future<void> init() async {
    if (_initialized || adsDisabled) return; // skip AdMob entirely when disabled
    _initialized = true;
    await MobileAds.instance.initialize();
    _loadInterstitial();
    _loadRewarded();
    _loadAppOpen();
  }

  // ── Interstitial (full-screen) ─────────────────────────────────────────────
  void _loadInterstitial() {
    InterstitialAd.load(
      adUnitId: AdIds.interstitial,
      request: const AdRequest(),
      adLoadCallback: InterstitialAdLoadCallback(
        onAdLoaded: (ad) => _interstitial = ad,
        onAdFailedToLoad: (_) => _interstitial = null,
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
  bool maybeShowInterstitial({void Function()? onDismiss, Duration? minGap}) {
    if (!adsEnabled || _showingFullScreen) return false;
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
    ad.fullScreenContentCallback = FullScreenContentCallback(
      onAdDismissedFullScreenContent: (ad) {
        _showingFullScreen = false;
        ad.dispose();
        _loadInterstitial();
        onDismiss?.call();
      },
      onAdFailedToShowFullScreenContent: (ad, _) {
        _showingFullScreen = false;
        ad.dispose();
        _loadInterstitial();
        onDismiss?.call();
      },
    );
    ad.show();
    return true;
  }

  /// Forced full-screen ad before an action (e.g. opening a video). Ignores the
  /// global min-gap — this is a mandatory slot — and runs [proceed] exactly once,
  /// after the ad is dismissed, or immediately if nothing is loaded / ads are off.
  /// Prefers a ready interstitial, then falls back to the rewarded ad so a slot is
  /// almost always filled (both are aggressively preloaded).
  void showForcedAd(void Function() proceed) {
    if (!adsEnabled || _showingFullScreen) {
      proceed();
      return;
    }
    final inter = _interstitial;
    if (inter == null) {
      // No interstitial ready — try the rewarded ad, else just proceed. Kick off a
      // reload so the next open has one.
      _loadInterstitial();
      if (_rewarded != null) {
        showRewardedGate(proceed);
      } else {
        _loadRewarded();
        proceed();
      }
      return;
    }
    _interstitial = null;
    _showingFullScreen = true;
    _lastFullScreen = DateTime.now();
    var done = false;
    void once() {
      if (done) return;
      done = true;
      proceed();
    }

    inter.fullScreenContentCallback = FullScreenContentCallback(
      onAdDismissedFullScreenContent: (ad) {
        _showingFullScreen = false;
        ad.dispose();
        _loadInterstitial();
        once();
      },
      onAdFailedToShowFullScreenContent: (ad, _) {
        _showingFullScreen = false;
        ad.dispose();
        _loadInterstitial();
        once();
      },
    );
    inter.show();
  }

  // ── Rewarded (grants ad-free time) ─────────────────────────────────────────
  void _loadRewarded() {
    RewardedAd.load(
      adUnitId: AdIds.rewarded,
      request: const AdRequest(),
      rewardedAdLoadCallback: RewardedAdLoadCallback(
        onAdLoaded: (ad) => _rewarded = ad,
        onAdFailedToLoad: (_) => _rewarded = null,
      ),
    );
  }

  /// TeraBox-style "watch a short video to continue" gate. Shows the rewarded ad
  /// and runs [proceed] exactly once — after the reward is earned, or immediately
  /// if no ad is ready / it's disabled. So the gated action (a download) always
  /// happens; the ad just fronts it when available. Never blocks for premium.
  void showRewardedGate(void Function() proceed) {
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
    _rewardedProceeded = false;
    void once() {
      if (_rewardedProceeded) return;
      _rewardedProceeded = true;
      proceed();
    }

    ad.fullScreenContentCallback = FullScreenContentCallback(
      onAdDismissedFullScreenContent: (ad) {
        _showingFullScreen = false;
        ad.dispose();
        _loadRewarded();
        once(); // proceed even if the user closed the ad before the reward
      },
      onAdFailedToShowFullScreenContent: (ad, _) {
        _showingFullScreen = false;
        ad.dispose();
        _loadRewarded();
        once();
      },
    );
    ad.show(onUserEarnedReward: (_, __) => once());
  }

  // ── App-open (resume from background) ──────────────────────────────────────
  void _loadAppOpen() {
    AppOpenAd.load(
      adUnitId: AdIds.appOpen,
      request: const AdRequest(),
      adLoadCallback: AppOpenAdLoadCallback(
        onAdLoaded: (ad) {
          _appOpen = ad;
          _appOpenLoadedAt = DateTime.now();
        },
        onAdFailedToLoad: (_) => _appOpen = null,
      ),
    );
  }

  /// Shows the app-open ad if it's loaded, still fresh, ads are on, and nothing
  /// else is showing. Called when the app returns to the foreground.
  void showAppOpenIfAvailable() {
    if (!adsEnabled || _showingFullScreen) return;
    final ad = _appOpen;
    final loadedAt = _appOpenLoadedAt;
    if (ad == null || loadedAt == null || DateTime.now().difference(loadedAt) > _appOpenMaxAge) {
      _loadAppOpen();
      return;
    }
    _appOpen = null;
    _showingFullScreen = true;
    ad.fullScreenContentCallback = FullScreenContentCallback(
      onAdDismissedFullScreenContent: (ad) {
        _showingFullScreen = false;
        ad.dispose();
        _loadAppOpen();
      },
      onAdFailedToShowFullScreenContent: (ad, _) {
        _showingFullScreen = false;
        ad.dispose();
        _loadAppOpen();
      },
    );
    ad.show();
  }
}
