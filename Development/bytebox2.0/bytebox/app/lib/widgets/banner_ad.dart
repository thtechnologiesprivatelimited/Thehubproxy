import 'package:flutter/material.dart';
import 'package:google_mobile_ads/google_mobile_ads.dart';

import '../ads/ad_ids.dart';
import '../ads/ads_manager.dart';
import '../core/analytics.dart';
import '../theme/tokens.dart';
import '../theme/typography.dart';

/// A bottom-anchored AdMob banner (real production unit). Renders nothing until
/// an ad actually loads, so it never leaves an empty gap or a broken frame, and
/// hides entirely while a rewarded ad-free window is active.
///
/// The banner is drawn as an explicitly labelled slot — its own surface, a rule
/// above it, an "Advertisement" caption and a gap below — never flush against
/// the tab bar. AdMob flagged the old layout (a bare AdWidget stacked straight
/// on top of [_CloudNav]) under Site Behavior: Navigation: an unlabelled ad
/// touching the navigation bar is an ad "in a placement intuitively meant for
/// navigation", and a thumb aiming at a tab lands on it. The label and the
/// separation are what make it read as an ad, so keep both.
class BannerAdBar extends StatefulWidget {
  /// Which surface this banner sits on. Banners are the lowest-eCPM format, so
  /// knowing which tab actually earns is what decides whether to keep, move or
  /// drop one — AdMob cannot tell them apart because every placement in the app
  /// shares a single banner unit.
  final String placement;
  const BannerAdBar({super.key, this.placement = 'unknown'});

  @override
  State<BannerAdBar> createState() => _BannerAdBarState();
}

class _BannerAdBarState extends State<BannerAdBar> {
  BannerAd? _ad;
  bool _loaded = false;

  @override
  void initState() {
    super.initState();
    if (AdsManager.instance.adsEnabled) _load(); // skip entirely when ads are off
  }

  void _load() {
    final started = DateTime.now();
    final place = widget.placement;
    Telemetry.log('ad.requested', {'placement': place, 'format': 'banner'});
    final ad = BannerAd(
      adUnitId: AdIds.banner,
      size: AdSize.banner,
      request: const AdRequest(),
      listener: BannerAdListener(
        onAdLoaded: (_) {
          Telemetry.log('ad.loaded', {
            'placement': place,
            'format': 'banner',
            'ms': DateTime.now().difference(started).inMilliseconds,
          });
          // A banner is "shown" the moment it loads into a mounted bar: unlike
          // the full-screen formats there is no separate impression callback.
          Telemetry.log('ad.shown', {'placement': place, 'format': 'banner'});
          if (mounted) setState(() => _loaded = true);
        },
        onAdFailedToLoad: (ad, e) {
          Telemetry.log('ad.failed',
              {'placement': place, 'format': 'banner', 'code': e.code});
          ad.dispose();
        },
        onAdClicked: (_) =>
            Telemetry.log('ad.clicked', {'placement': place, 'format': 'banner'}),
        onPaidEvent: (_, value, precision, currency) => Telemetry.log('ad.revenue', {
          'placement': place,
          'format': 'banner',
          'micros': (value * 1000000).round(),
          'currency': currency,
          'precision': precision.index,
        }),
      ),
    );
    _ad = ad;
    ad.load();
  }

  @override
  void dispose() {
    _ad?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final ad = _ad;
    // Hide the banner during a rewarded ad-free window.
    if (!_loaded || ad == null || !AdsManager.instance.adsEnabled) return const SizedBox.shrink();
    return Container(
      width: double.infinity,
      color: AppColors.surface,
      // 10px of dead space under the ad so the banner never abuts the tab bar.
      padding: const EdgeInsets.only(top: 4, bottom: 10),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(height: 1, color: AppColors.borderSubtle),
          Padding(
            padding: const EdgeInsets.only(top: 4, bottom: 3),
            child: Text('ADVERTISEMENT',
                style: AppText.overline(color: AppColors.textSecondary).copyWith(fontSize: 9)),
          ),
          SizedBox(
            width: ad.size.width.toDouble(),
            height: ad.size.height.toDouble(),
            child: AdWidget(ad: ad),
          ),
        ],
      ),
    );
  }
}
