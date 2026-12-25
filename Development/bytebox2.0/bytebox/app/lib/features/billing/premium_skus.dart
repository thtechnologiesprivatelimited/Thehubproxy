/// The ByteBox Premium ladder — the ONE place the product ids live.
///
/// These strings must stay identical in three systems:
///   1. this file (what the paywall shows and buys)
///   2. the Google Play catalog (productId + basePlanId)
///   3. the RevenueCat product `store_identifier` (`<productId>:<basePlanId>`)
///
/// A mismatch between any two makes the plan unbuyable while every log stays
/// clean, which is exactly how Unfyltered shipped a release where no Android
/// user could subscribe. `bytebox_billing_test.dart` pins these against the
/// live store identifiers.
library;

class PremiumSku {
  final String productId; // Play subscription id
  final String basePlanId; // Play base plan id
  final String packageKey; // RevenueCat package lookup_key
  final String title;
  final String subtitle;

  /// Editorial price, shown only until the live store price resolves.
  final String fallbackPrice;
  final String? badge;

  const PremiumSku({
    required this.productId,
    required this.basePlanId,
    required this.packageKey,
    required this.title,
    required this.subtitle,
    required this.fallbackPrice,
    this.badge,
  });

  /// How Google Play reports this product: `<subscriptionId>:<basePlanId>`.
  /// StoreKit reports it bare, which is why every lookup must tolerate both.
  String get storeIdentifier => '$productId:$basePlanId';
}

/// Ordered cheapest-first; the paywall defaults to the yearly tile.
const premiumSkus = <PremiumSku>[
  PremiumSku(
    productId: 'bytebox_premium_weekly',
    basePlanId: 'base',
    packageKey: r'$rc_weekly',
    title: 'Weekly',
    subtitle: 'Billed every week',
    fallbackPrice: '₹59',
  ),
  PremiumSku(
    productId: 'bytebox_premium_monthly',
    basePlanId: 'base',
    packageKey: r'$rc_monthly',
    title: 'Monthly',
    subtitle: 'Billed monthly',
    fallbackPrice: '₹199',
  ),
  PremiumSku(
    productId: 'bytebox_premium_yearly',
    basePlanId: 'base',
    packageKey: r'$rc_annual',
    title: 'Yearly',
    subtitle: 'Billed annually',
    fallbackPrice: '₹1,199',
    badge: 'BEST VALUE · SAVE 50%',
  ),
];

/// Index of the tile selected when the paywall opens (yearly).
const premiumDefaultIndex = 2;
