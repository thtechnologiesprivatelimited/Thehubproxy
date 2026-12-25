import 'package:flutter/material.dart';

import '../theme/tokens.dart';
import '../theme/typography.dart';
import 'ads_manager.dart';

/// Opt-in wrapper around [AdsManager.showRewardedGate].
///
/// A rewarded ad may only start after the user has been told an ad is coming,
/// what they get for it, and has been given a way to decline. The old gates
/// called `showRewardedGate` straight off a "Download" / "Watch full video"
/// tap, so the ad opened where the content was expected — which is what AdMob
/// flagged under Site Behavior: Navigation ("ads that might be mistaken for
/// menu, navigation or download links", "false claims of streaming content, or
/// downloads"). Routing every rewarded slot through this sheet is what makes
/// the ad an offer instead of a disguised button.
///
/// [proceed] runs when the user accepts and the ad finishes (or immediately if
/// no ad was available — the gate is never allowed to block the feature on a
/// fill failure).
///
/// Declining does nothing: no ad, no action. The ad is the price of the gated
/// thing, for downloads as well as for a shared video — watching it is how the
/// download is paid for, so a decline has to mean no download rather than a
/// free one.
Future<void> showRewardedOptIn(
  BuildContext context, {
  required String title,
  required String message,
  required String cta,
  required String placement,
  required void Function() proceed,
}) async {
  // Ads off (premium / ad-free build) → the offer is meaningless, just do it.
  if (!AdsManager.instance.adsEnabled) {
    proceed();
    return;
  }
  final accepted = await showDialog<bool>(
    context: context,
    builder: (ctx) => AlertDialog(
      backgroundColor: AppColors.surface,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.card)),
      title: Text(title, style: AppText.title()),
      content: Text(message, style: AppText.body(color: AppColors.textSecondary)),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(ctx, false),
          child: Text('Not now', style: AppText.body(color: AppColors.textSecondary)),
        ),
        TextButton(
          onPressed: () => Navigator.pop(ctx, true),
          child: Text(cta,
              style: AppText.body(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700)),
        ),
      ],
    ),
  );
  if (accepted != true) return;
  AdsManager.instance.showRewardedGate(proceed, placement: placement);
}
