import 'dart:async';
import 'dart:developer' as dev;

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:google_mobile_ads/google_mobile_ads.dart';

import '../../ads/ad_ids.dart';
import '../../ads/ads_manager.dart';
import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../core/session.dart';

/// Watch & Earn rewarded ads.
///
/// Deliberately its OWN loader, not AdsManager's: that instance is the
/// share-wall gate (fire-and-forget, proceeds even without a reward), while
/// this one must carry per-user server-side-verification options so Google's
/// signed callback can tell the backend WHO to credit.
///
/// The client never grants coins. It shows the ad, then polls the wallet until
/// the SSV callback lands — exactly the coin-pack pattern.
enum EarnAdResult {
  /// Reward earned and the server credited it.
  credited,

  /// Reward earned; the callback hasn't landed yet (it will).
  pending,

  /// Closed before earning the reward.
  dismissed,

  /// No ad available right now.
  unavailable,
}

class EarnAdsService {
  EarnAdsService(this._ref);
  final Ref _ref;

  RewardedAd? _ad;
  bool _loading = false;
  bool _showing = false;

  bool get ready => _ad != null;

  /// Preloads one rewarded ad. Safe to call repeatedly.
  Future<void> preload() async {
    if (_ad != null || _loading || AdsManager.adsDisabled) return;
    _loading = true;
    final completer = Completer<void>();
    RewardedAd.load(
      adUnitId: AdIds.rewarded,
      request: const AdRequest(),
      rewardedAdLoadCallback: RewardedAdLoadCallback(
        onAdLoaded: (ad) {
          _ad = ad;
          _loading = false;
          if (!completer.isCompleted) completer.complete();
        },
        onAdFailedToLoad: (err) {
          dev.log('earn rewarded load failed: $err', name: 'earn');
          _ad = null;
          _loading = false;
          if (!completer.isCompleted) completer.complete();
        },
      ),
    );
    return completer.future;
  }

  /// Shows one rewarded ad and waits for the coins to land.
  ///
  /// [onCoins] fires with the credited amount when the wallet moves, so the
  /// screen can celebrate with the real number.
  Future<EarnAdResult> watchOne({void Function(int coins)? onCoins}) async {
    if (AdsManager.adsDisabled) return EarnAdResult.unavailable;
    if (_showing) return EarnAdResult.unavailable;
    if (_ad == null) await preload();
    final ad = _ad;
    if (ad == null) return EarnAdResult.unavailable;

    final userId = _ref.read(sessionProvider).user?.id ?? '';
    if (userId.isEmpty) return EarnAdResult.unavailable;

    // THE credit contract: Google signs a callback carrying this user_id and
    // custom_data, and the server credits from that alone. Without these the
    // reward can never be attributed — set them BEFORE show().
    try {
      await ad.setServerSideOptions(
        ServerSideVerificationOptions(userId: userId, customData: 'watch_earn'),
      );
    } catch (e) {
      dev.log('earn ssv options failed: $e', name: 'earn');
      return EarnAdResult.unavailable;
    }

    // The success baseline is the AD-SPECIFIC counter, never the wallet total:
    // the wallet moves for sales, commission and bonuses too, so a wallet
    // delta would celebrate someone's marketplace sale as an ad reward — and a
    // clawback-debt user (spendable pinned to 0) could never see success at
    // all. watched_today/coins_today move ONLY when the SSV credit for THIS
    // user lands. And like the coin-pack flow: no baseline, no ad — a zero
    // fallback would report the whole day's coins as this one reward.
    final api = _ref.read(apiClientProvider);
    EarnStatus? pre;
    for (var i = 0; i < 2 && pre == null; i++) {
      try {
        pre = await api.earnStatus();
      } catch (_) {
        if (i == 0) await Future<void>.delayed(const Duration(milliseconds: 600));
      }
    }
    if (pre == null) return EarnAdResult.unavailable;
    if (pre.capReached) return EarnAdResult.unavailable;

    _ad = null;
    _showing = true;
    var earned = false;
    final done = Completer<void>();
    ad.fullScreenContentCallback = FullScreenContentCallback(
      onAdDismissedFullScreenContent: (ad) {
        _showing = false;
        ad.dispose();
        unawaited(preload()); // keep the next one warm
        if (!done.isCompleted) done.complete();
      },
      onAdFailedToShowFullScreenContent: (ad, err) {
        dev.log('earn rewarded show failed: $err', name: 'earn');
        _showing = false;
        ad.dispose();
        unawaited(preload());
        if (!done.isCompleted) done.complete();
      },
    );
    await ad.show(onUserEarnedReward: (_, _) => earned = true);
    await done.future;

    if (!earned) return EarnAdResult.dismissed;

    // Poll for the SSV credit. Google's callback is usually near-instant but
    // is not synchronous with the dismiss.
    for (var i = 0; i < 10; i++) {
      await Future<void>.delayed(Duration(milliseconds: i == 0 ? 700 : 1200));
      try {
        final now = await api.earnStatus();
        if (now.watchedToday > pre.watchedToday) {
          onCoins?.call(now.coinsToday - pre.coinsToday);
          return EarnAdResult.credited;
        }
      } catch (e) {
        dev.log('earn status poll $i failed: $e', name: 'earn');
      }
    }
    return EarnAdResult.pending;
  }

  void dispose() {
    _ad?.dispose();
    _ad = null;
  }
}

final earnAdsServiceProvider = Provider<EarnAdsService>((ref) {
  final svc = EarnAdsService(ref);
  ref.onDispose(svc.dispose);
  return svc;
});
