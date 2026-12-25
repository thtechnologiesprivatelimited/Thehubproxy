import 'dart:math';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/session.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import 'pricing_screen.dart';

const _kPromoSeen = 'premium.promo.seen';

/// How often the promo reappears on later opens (1-in-N cold starts), so it
/// stays an occasional nudge rather than a wall on every launch.
const _repeatOneIn = 3;

/// A dismissible upgrade prompt shown on app open — always the first time the
/// app is opened after install, then on a random ~1-in-[_repeatOneIn] opens
/// after that. Free users only.
///
/// Deliberately shown BEFORE the app-open ad (see HomeShell): the upgrade offer
/// is the thing that removes ads, so burying it behind one is backwards.
///
/// Returns true if it was actually shown, letting the caller hold the ad back
/// until the user has dealt with this.
Future<bool> maybeShowPremiumPromo(BuildContext context, WidgetRef ref) async {
  final user = ref.read(sessionProvider).user;
  if (user == null || user.isPremium) return false;

  final store = ref.read(secureStorageProvider);
  var firstEver = false;
  try {
    firstEver = (await store.read(key: _kPromoSeen)) == null;
  } catch (_) {/* storage unavailable → treat as a repeat open */}

  // First open after install always shows; later opens are occasional.
  if (!firstEver && Random().nextInt(_repeatOneIn) != 0) return false;
  if (firstEver) {
    try {
      await store.write(key: _kPromoSeen, value: 'true');
    } catch (_) {/* best effort */}
  }

  if (!context.mounted) return false;
  await showModalBottomSheet<void>(
    context: context,
    backgroundColor: Colors.transparent,
    isScrollControlled: true,
    builder: (_) => const _PremiumPromoSheet(),
  );
  return true;
}

class _PremiumPromoSheet extends StatelessWidget {
  const _PremiumPromoSheet();

  @override
  Widget build(BuildContext context) {
    Widget perk(IconData icon, String text) => Padding(
          padding: const EdgeInsets.only(bottom: 10),
          child: Row(children: [
            Icon(icon, color: AppColors.primary, size: 19),
            const SizedBox(width: 11),
            Expanded(child: Text(text, style: AppText.body())),
          ]),
        );

    return Container(
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: const BorderRadius.vertical(top: Radius.circular(AppRadii.sheet)),
      ),
      padding: const EdgeInsets.fromLTRB(22, 10, 22, 22),
      child: SafeArea(
        top: false,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Center(
              child: Container(
                width: 40,
                height: 4,
                margin: const EdgeInsets.only(bottom: 18),
                decoration: BoxDecoration(color: AppColors.borderGlass, borderRadius: BorderRadius.circular(2)),
              ),
            ),
            Row(children: [
              Container(
                width: 46,
                height: 46,
                alignment: Alignment.center,
                decoration: BoxDecoration(gradient: AppGradients.button, borderRadius: BorderRadius.circular(14)),
                child: const Icon(Icons.workspace_premium_rounded, color: Colors.white, size: 26),
              ),
              const SizedBox(width: 13),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('ByteBox Premium', style: AppText.h2()),
                    const SizedBox(height: 2),
                    Text('Go ad-free, unlock everything', style: AppText.caption()),
                  ],
                ),
              ),
            ]),
            const SizedBox(height: 20),
            perk(Icons.block_rounded, 'No ads, anywhere in the app'),
            perk(Icons.cloud_done_rounded, 'Unlimited backup'),
            perk(Icons.bolt_rounded, 'Faster uploads, no throttling'),
            const SizedBox(height: 12),
            FilledButton(
              style: FilledButton.styleFrom(
                backgroundColor: AppColors.primary,
                padding: const EdgeInsets.symmetric(vertical: 14),
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.button)),
              ),
              onPressed: () {
                Navigator.pop(context);
                Navigator.of(context).push(
                  MaterialPageRoute(builder: (_) => const PricingScreen(source: 'open_promo')),
                );
              },
              child: Text('See plans', style: AppText.body(color: Colors.white).copyWith(fontWeight: FontWeight.w700)),
            ),
            const SizedBox(height: 4),
            TextButton(
              onPressed: () => Navigator.pop(context),
              child: Text('Not now', style: AppText.body(color: AppColors.textSecondary)),
            ),
          ],
        ),
      ),
    );
  }
}
