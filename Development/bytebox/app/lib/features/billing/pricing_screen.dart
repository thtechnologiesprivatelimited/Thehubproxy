import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/analytics.dart';
import '../../core/api_client.dart';
import '../../core/session.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/buttons.dart';
import '../../widgets/glass.dart';
import 'premium_skus.dart';
import 'purchases_service.dart';

/// Billing period wording, derived from the RevenueCat package key so the copy
/// can never drift from the SKU it labels.
String _periodLabel(String packageKey) => switch (packageKey) {
      r'$rc_weekly' => 'per week',
      r'$rc_monthly' => 'per month',
      r'$rc_annual' => 'per year',
      _ => '',
    };

/// Funnel `cycle` value for the pricing.plan_selected event.
String _cycleName(int index) => switch (premiumSkus[index].packageKey) {
      r'$rc_weekly' => 'weekly',
      r'$rc_monthly' => 'monthly',
      _ => 'yearly',
    };

/// Premium benefits shown as the blue-check comparison list.
const _benefits = <(IconData, String, String)>[
  (Icons.all_inclusive_rounded, 'Unlimited backup', 'Photos, videos and files — no storage ceiling'),
  (Icons.block_rounded, 'No ads, ever', 'A clean, distraction-free experience'),
  (Icons.bolt_rounded, 'Full-speed uploads', 'Unthrottled transfers, parallel and resumable'),
  (Icons.lock_rounded, 'Encrypted & private', 'Your files are encrypted at rest and in transit'),
  (Icons.support_agent_rounded, 'Priority support', 'Jump the queue with a real human, fast'),
  (Icons.insert_drive_file_rounded, 'Larger file sizes', 'Send and stream files up to 20 GB each'),
];

const _trustBadges = <(IconData, String)>[
  (Icons.shield_rounded, 'AES-256 encrypted'),
  (Icons.verified_user_rounded, 'GDPR ready'),
  (Icons.replay_rounded, 'Cancel anytime'),
  // Never claim "zero-knowledge" here: the backend transcodes uploads for
  // streaming, so it can read them — a false claim at the point of sale is a
  // refund/policy hazard, not marketing.
  (Icons.lock_outline_rounded, 'Never sold to advertisers'),
];

class PricingScreen extends ConsumerStatefulWidget {
  /// Where the paywall was opened from (for the upgrade-intent funnel).
  final String source;
  const PricingScreen({super.key, this.source = 'unknown'});

  @override
  ConsumerState<PricingScreen> createState() => _PricingScreenState();
}

class _PricingScreenState extends ConsumerState<PricingScreen> {
  // Index into `premiumSkus` (weekly / monthly / yearly). Defaults to yearly.
  int _selected = premiumDefaultIndex;

  // Furthest point reached in the funnel, for the abandonment event on leave.
  String _furthest = 'viewed';
  bool _purchased = false;
  bool _busy = false;

  /// Ladder resolved against live store prices. Starts from the editorial
  /// fallbacks so the tiles never render empty or flicker a wrong number.
  List<ResolvedSku> _skus = [
    for (final s in premiumSkus) ResolvedSku(s, null, s.fallbackPrice),
  ];

  /// Server-side kill-switch (`billing_enabled` from GET /v1/config). While
  /// false the paywall keeps its pre-billing behaviour, so the flag can pull
  /// checkout without shipping a store release.
  bool _billingEnabled = false;

  /// The store's currently active premium product for this user (bare id), so
  /// an existing subscriber sees "Switch plan" instead of a dead-end. Null for
  /// free users or when the store can't say.
  String? _activeProductId;

  // Captured in initState so dispose() never touches `ref` during teardown
  // (Riverpod disallows ref use in dispose — the dismissed event was lost).
  late final Analytics _analytics = ref.read(analyticsProvider);

  @override
  void initState() {
    super.initState();
    // Top of the upgrade-intent funnel.
    _analytics.pricingViewed(widget.source);
    _loadOfferings();
  }

  Future<void> _loadOfferings({bool force = false}) async {
    final api = ref.read(apiClientProvider);
    final purchases = ref.read(purchasesServiceProvider);
    bool enabled = false;
    try {
      final cfg = await api.serverConfig();
      enabled = (cfg['billing_enabled'] as bool?) ?? false;
    } catch (_) {
      // Config unreachable -> stay disabled. Fail closed: better a paywall that
      // says "not available" than a Buy button that takes money and cannot
      // deliver. (A tap on the disabled CTA retries this load, so one failed
      // fetch no longer dead-ends the whole visit.)
    }
    if (enabled && purchases.available) {
      await purchases.warmOfferings(force: force);
    }
    // Which plan an existing subscriber is on, for the Switch-plan CTA.
    final isPremium = ref.read(sessionProvider).user?.isPremium ?? false;
    final active = (enabled && purchases.available && isPremium)
        ? await purchases.activePremiumProductId()
        : null;
    if (!mounted) return;
    setState(() {
      _billingEnabled = enabled && purchases.available;
      _activeProductId = active;
      if (_billingEnabled) _skus = purchases.resolve();
    });
  }

  bool get _canBuy => _billingEnabled && _skus[_selected].buyable;

  Future<void> _startPremium() async {
    // Upgrade intent — recorded before the store sheet, so the funnel still
    // captures taps that end in a cancelled purchase.
    _furthest = 'tapped';
    _analytics.pricingStartTapped();

    if (!_billingEnabled) {
      // One transient /v1/config failure must not kill the visit: retry the
      // load on the very tap the user makes, and only toast if it still
      // reports disabled (which is then the real kill switch speaking).
      setState(() => _busy = true);
      await _loadOfferings(force: true);
      if (!mounted) return;
      setState(() => _busy = false);
      if (!_billingEnabled) {
        _toast('Premium is not available just yet — check back shortly.');
        return;
      }
    }
    final target = _skus[_selected];
    if (!target.buyable) {
      // One unavailable plan must not read as "billing is broken".
      _toast('That plan is unavailable right now. Try another.');
      return;
    }

    setState(() => _busy = true);
    final outcome = await ref.read(purchasesServiceProvider).purchase(target);
    if (!mounted) return;
    setState(() => _busy = false);

    switch (outcome.status) {
      case PurchaseStatus.success:
        // Suppresses the abandonment event that dispose() would otherwise fire.
        _purchased = true;
        _toast("You're on Premium — enjoy the unlimited space.");
        if (mounted) Navigator.of(context).maybePop();
      case PurchaseStatus.pending:
        // Paid, entitlement not visible yet. Must NOT read as a failure or the
        // user pays twice; the reconcile continues in the background.
        _purchased = true;
        _toast(outcome.message ??
            "Payment received — Premium unlocks as soon as it clears.");
        if (mounted) Navigator.of(context).maybePop();
      case PurchaseStatus.cancelled:
        break; // user backed out; the funnel already has the tap
      case PurchaseStatus.failed:
      case PurchaseStatus.unavailable:
        _toast(outcome.message ?? 'Purchase could not be completed.');
    }
  }

  Future<void> _restore() async {
    setState(() => _busy = true);
    final outcome = await ref.read(purchasesServiceProvider).restore();
    if (!mounted) return;
    setState(() => _busy = false);
    // pending counts as recovered: purchase() delegates here on
    // productAlreadyPurchasedError, where the money has definitely moved.
    if (outcome.ok || outcome.status == PurchaseStatus.pending) {
      _purchased = true;
      _toast(outcome.status == PurchaseStatus.pending
          ? (outcome.message ?? 'Payment received — unlocking Premium.')
          : 'Premium restored.');
      if (mounted) Navigator.of(context).maybePop();
    } else {
      _toast(outcome.message ?? 'No previous purchase found.');
    }
  }

  void _toast(String message) {
    if (!mounted) return;
    ScaffoldMessenger.of(context)
      ..clearSnackBars()
      ..showSnackBar(SnackBar(
        behavior: SnackBarBehavior.floating,
        backgroundColor: AppColors.primaryDark,
        content: Text(message),
      ));
  }

  @override
  void dispose() {
    // Leaving without buying = abandonment. Records how far they got, so the
    // funnel shows exactly where upgrade interest leaks.
    if (!_purchased) {
      _analytics.pricingDismissed(_furthest);
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final user = ref.watch(sessionProvider).user;
    final isPremium = user?.isPremium ?? false;
    final topPad = MediaQuery.of(context).padding.top;

    // Prices come from the live store (or the editorial fallback in
    // premium_skus.dart) — never from arithmetic over /v1/plans. Three
    // independent sources of price truth is exactly how a paywall ends up
    // advertising a number the store will not charge.

    return Scaffold(
      backgroundColor: AppColors.canvas,
      body: Column(
        children: [
          Expanded(
            child: ListView(
              padding: EdgeInsets.fromLTRB(16, topPad + 8, 16, 20),
              children: [
                _TopBar(onClose: () => Navigator.of(context).maybePop()),
                const SizedBox(height: 14),
                const _Hero(),
                const SizedBox(height: 18),
                const SectionEyebrow('Choose your plan'),
                _PlanSelector(
                  skus: _skus,
                  selected: _selected,
                  onSelect: (i) {
                    setState(() => _selected = i);
                    if (_furthest == 'viewed') _furthest = 'selected';
                    _analytics.pricingPlanSelected(_cycleName(i));
                  },
                ),
                const SizedBox(height: 22),
                const SectionEyebrow("What's included"),
                const _BenefitsCard(),
                const SizedBox(height: 22),
                const SectionEyebrow('Free vs Premium'),
                const _CompareCard(),
                const SizedBox(height: 22),
                const _TrustRow(),
                const SizedBox(height: 16),
                const _Reassurance(),
              ],
            ),
          ),
          // Bottom CTA — the big blue Start Premium action. For an existing
          // subscriber the same button becomes "Switch plan" when a different
          // tier is selected (Play executes it as a native prorated plan
          // change — see PurchasesService.purchase), so the screen is no
          // longer a dead-end for the people already paying us.
          _BottomCta(
            isPremium: isPremium,
            currentPlan: isPremium &&
                _activeProductId != null &&
                _skus[_selected].sku.productId == _activeProductId,
            canSwitch: isPremium &&
                _activeProductId != null &&
                _skus[_selected].sku.productId != _activeProductId &&
                _canBuy,
            sku: _skus[_selected],
            busy: _busy,
            billingEnabled: _billingEnabled,
            canBuy: _canBuy,
            // Restore must work even while the buy kill-switch is down — the
            // reinstalling subscriber it exists for is exactly who a config
            // outage would otherwise strand.
            restoreAvailable: ref.read(purchasesServiceProvider).available,
            onPressed: _busy ? null : _startPremium,
            onRestore: _busy ? null : _restore,
            onRetry: () => _loadOfferings(force: true),
          ),
        ],
      ),
    );
  }
}

class _TopBar extends StatelessWidget {
  final VoidCallback onClose;
  const _TopBar({required this.onClose});

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
          decoration: BoxDecoration(
            color: AppColors.bannerTint,
            borderRadius: BorderRadius.circular(AppRadii.chip),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(Icons.workspace_premium_rounded, size: 16, color: AppColors.primary),
              const SizedBox(width: 6),
              Text('ByteBox Premium', style: AppText.caption(color: AppColors.primaryDark).copyWith(fontWeight: FontWeight.w700)),
            ],
          ),
        ),
        const Spacer(),
        InkWell(
          onTap: onClose,
          borderRadius: BorderRadius.circular(20),
          child: Container(
            width: 36,
            height: 36,
            decoration: BoxDecoration(
              color: AppColors.surface,
              shape: BoxShape.circle,
              border: Border.all(color: AppColors.borderSubtle),
            ),
            child: Icon(Icons.close_rounded, size: 20, color: AppColors.textSecondary),
          ),
        ),
      ],
    );
  }
}

class _Hero extends StatelessWidget {
  const _Hero();

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.fromLTRB(22, 24, 22, 24),
      decoration: BoxDecoration(
        gradient: AppGradients.aurora,
        borderRadius: BorderRadius.circular(AppRadii.card + 4),
        boxShadow: [auroraGlow(AppColors.accentIndigo, opacity: 0.28, blur: 28, offset: const Offset(0, 12))],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 5),
            decoration: BoxDecoration(
              color: Colors.white.withValues(alpha: 0.18),
              borderRadius: BorderRadius.circular(AppRadii.chip),
              border: Border.all(color: Colors.white.withValues(alpha: 0.25)),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                const Icon(Icons.auto_awesome_rounded, size: 14, color: Colors.white),
                const SizedBox(width: 6),
                Text('UPGRADE', style: AppText.overline(color: Colors.white)),
              ],
            ),
          ),
          const SizedBox(height: 16),
          Text('ByteBox Premium', style: AppText.display(color: Colors.white)),
          const SizedBox(height: 8),
          Text(
            'Unlimited storage, fully encrypted, and absolutely no ads. Everything you back up, kept safe at full speed.',
            style: AppText.body(color: Colors.white.withValues(alpha: 0.92)),
          ),
          const SizedBox(height: 18),
          Row(
            children: const [
              _HeroStat(value: '∞', label: 'Storage'),
              _HeroDivider(),
              _HeroStat(value: '20 GB', label: 'Per file'),
              _HeroDivider(),
              _HeroStat(value: '0', label: 'Ads'),
            ],
          ),
        ],
      ),
    );
  }
}

class _HeroStat extends StatelessWidget {
  final String value;
  final String label;
  const _HeroStat({required this.value, required this.label});

  @override
  Widget build(BuildContext context) {
    return Expanded(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(value, style: AppText.number(22, weight: FontWeight.w700, color: Colors.white)),
          const SizedBox(height: 2),
          Text(label, style: AppText.caption(color: Colors.white.withValues(alpha: 0.82))),
        ],
      ),
    );
  }
}

class _HeroDivider extends StatelessWidget {
  const _HeroDivider();
  @override
  Widget build(BuildContext context) => Container(
        width: 1,
        height: 30,
        margin: const EdgeInsets.symmetric(horizontal: 14),
        color: Colors.white.withValues(alpha: 0.22),
      );
}

class _PlanSelector extends StatefulWidget {
  final List<ResolvedSku> skus;
  final int selected;
  final ValueChanged<int> onSelect;

  const _PlanSelector({
    required this.skus,
    required this.selected,
    required this.onSelect,
  });

  @override
  State<_PlanSelector> createState() => _PlanSelectorState();
}

class _PlanSelectorState extends State<_PlanSelector> {
  /// Fixed card width. Three Expanded tiles used to split the screen width,
  /// which on a 360dp phone left ~73dp of content per card — "Weekly" wrapped
  /// to "Week/ly" and "₹1,199.00" broke across four lines (founder screenshot,
  /// 2026-08-13). Cards are now a fixed comfortable width and the ROW scrolls
  /// horizontally instead of the text scrolling vertically inside the card.
  static const _cardWidth = 150.0;
  static const _gap = 10.0;

  final _scroll = ScrollController();

  @override
  void initState() {
    super.initState();
    // The default selection is the LAST card (yearly, the best-value badge).
    // With a horizontal scroller it would otherwise sit off-screen on narrow
    // phones — scroll it into view once the first layout exists, so the user
    // opens onto the plan we preselected for them, with the cheaper cards
    // peeking on the left as the scroll affordance.
    WidgetsBinding.instance.addPostFrameCallback((_) => _reveal(widget.selected, animate: false));
  }

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  void _reveal(int index, {bool animate = true}) {
    if (!_scroll.hasClients) return;
    final target = (index * (_cardWidth + _gap) -
            (_scroll.position.viewportDimension - _cardWidth) / 2)
        .clamp(0.0, _scroll.position.maxScrollExtent);
    if (animate) {
      _scroll.animateTo(target, duration: AppDur.micro, curve: Curves.easeOut);
    } else {
      _scroll.jumpTo(target);
    }
  }

  @override
  Widget build(BuildContext context) {
    // IntrinsicHeight keeps the three cards equal-height inside the horizontal
    // scroller (fixed-width children make it cheap). The scroll view bounds the
    // cross axis, so this is safe inside the outer ListView.
    return SingleChildScrollView(
      controller: _scroll,
      scrollDirection: Axis.horizontal,
      clipBehavior: Clip.none,
      child: IntrinsicHeight(
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            for (var i = 0; i < widget.skus.length; i++) ...[
              if (i > 0) const SizedBox(width: _gap),
              SizedBox(
                width: _cardWidth,
                child: _PlanTile(
                  title: widget.skus[i].sku.title,
                  price: widget.skus[i].price,
                  period: _periodLabel(widget.skus[i].sku.packageKey),
                  sub: widget.skus[i].sku.subtitle,
                  badge: widget.skus[i].sku.badge,
                  selected: widget.selected == i,
                  onTap: () {
                    widget.onSelect(i);
                    _reveal(i);
                  },
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _PlanTile extends StatelessWidget {
  final String title;
  final String price;
  final String period;
  final String sub;
  final String? badge;
  final bool selected;
  final VoidCallback onTap;

  const _PlanTile({
    required this.title,
    required this.price,
    required this.period,
    required this.sub,
    this.badge,
    required this.selected,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      child: AnimatedContainer(
        duration: AppDur.micro,
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 16),
        decoration: BoxDecoration(
          color: AppColors.surface,
          borderRadius: BorderRadius.circular(AppRadii.card),
          border: Border.all(
            color: selected ? AppColors.primary : AppColors.borderSubtle,
            width: selected ? 2 : 1,
          ),
          boxShadow: selected ? [auroraGlow(AppColors.primary, opacity: 0.16, blur: 18)] : [cardShadow],
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text(title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppText.title()),
                ),
                Icon(
                  selected ? Icons.check_circle_rounded : Icons.circle_outlined,
                  size: 20,
                  color: selected ? AppColors.primary : AppColors.textTertiary,
                ),
              ],
            ),
            const SizedBox(height: 10),
            // FittedBox instead of Flexible-wrap: a price must never break
            // across lines ("₹1,1/99./00" is how the paywall looked on a 360dp
            // phone). If the live store string outgrows the card, the whole
            // line scales down a notch and stays one line.
            FittedBox(
              fit: BoxFit.scaleDown,
              alignment: Alignment.centerLeft,
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.baseline,
                textBaseline: TextBaseline.alphabetic,
                children: [
                  Text(price, style: AppText.number(24, weight: FontWeight.w700)),
                  const SizedBox(width: 4),
                  Text(period, style: AppText.caption()),
                ],
              ),
            ),
            const SizedBox(height: 6),
            Text(sub,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: AppText.caption(color: AppColors.textTertiary)),
            if (badge != null) ...[
              const SizedBox(height: 12),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 5),
                decoration: BoxDecoration(
                  gradient: AppGradients.button,
                  borderRadius: BorderRadius.circular(AppRadii.chip),
                ),
                child: FittedBox(
                  fit: BoxFit.scaleDown,
                  child: Text(
                    badge!,
                    maxLines: 1,
                    style: AppText.overline(color: AppColors.textOnAccent).copyWith(letterSpacing: 0.6),
                  ),
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _BenefitsCard extends StatelessWidget {
  const _BenefitsCard();

  @override
  Widget build(BuildContext context) {
    return GlassCard(
      padding: const EdgeInsets.all(6),
      child: Column(
        children: [
          for (var i = 0; i < _benefits.length; i++) ...[
            _BenefitRow(icon: _benefits[i].$1, title: _benefits[i].$2, sub: _benefits[i].$3),
            if (i != _benefits.length - 1)
              Divider(height: 1, thickness: 1, color: AppColors.divider, indent: 58, endIndent: 12),
          ],
        ],
      ),
    );
  }
}

class _BenefitRow extends StatelessWidget {
  final IconData icon;
  final String title;
  final String sub;
  const _BenefitRow({required this.icon, required this.title, required this.sub});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 12),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          AuroraIconTile(icon: icon, size: 38, iconSize: 19),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title, style: AppText.title()),
                const SizedBox(height: 2),
                Text(sub, style: AppText.caption()),
              ],
            ),
          ),
          const SizedBox(width: 8),
          Container(
            width: 22,
            height: 22,
            decoration: BoxDecoration(color: AppColors.primary, shape: BoxShape.circle),
            child: const Icon(Icons.check_rounded, size: 15, color: Colors.white),
          ),
        ],
      ),
    );
  }
}

class _CompareCard extends StatelessWidget {
  const _CompareCard();

  static const _rows = <(String, bool, bool)>[
    ('Storage cap', true, false), // free: capped (no), premium: unlimited (yes)
    ('Ad-free experience', false, true),
    ('Full-speed uploads', false, true),
    ('Source-quality streaming', false, true),
    ('Files up to 20 GB', false, true),
    ('Priority support', false, true),
  ];

  @override
  Widget build(BuildContext context) {
    return SolidCard(
      padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
      child: Column(
        children: [
          Row(
            children: [
              const Spacer(),
              SizedBox(width: 52, child: Center(child: Text('Free', style: AppText.caption()))),
              const SizedBox(width: 8),
              SizedBox(
                width: 64,
                child: Center(
                  child: Text('Premium', style: AppText.caption(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700)),
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          Divider(height: 1, thickness: 1, color: AppColors.divider),
          for (final r in _rows) _CompareRow(label: r.$1, free: r.$2, premium: r.$3),
        ],
      ),
    );
  }
}

class _CompareRow extends StatelessWidget {
  final String label;
  final bool free;
  final bool premium;
  const _CompareRow({required this.label, required this.free, required this.premium});

  Widget _mark(bool on, {required bool accent}) {
    if (on) {
      return Icon(Icons.check_circle_rounded, size: 20, color: accent ? AppColors.primary : AppColors.success);
    }
    return Icon(Icons.remove_rounded, size: 18, color: AppColors.textTertiary);
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 11),
      child: Row(
        children: [
          Expanded(child: Text(label, style: AppText.body())),
          SizedBox(width: 52, child: Center(child: _mark(free, accent: false))),
          const SizedBox(width: 8),
          SizedBox(width: 64, child: Center(child: _mark(premium, accent: true))),
        ],
      ),
    );
  }
}

class _TrustRow extends StatelessWidget {
  const _TrustRow();

  @override
  Widget build(BuildContext context) {
    return Wrap(
      spacing: 10,
      runSpacing: 10,
      children: [
        for (final b in _trustBadges)
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
            decoration: BoxDecoration(
              color: AppColors.surface,
              borderRadius: BorderRadius.circular(AppRadii.chip),
              border: Border.all(color: AppColors.borderSubtle),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(b.$1, size: 16, color: AppColors.primary),
                const SizedBox(width: 7),
                Text(b.$2, style: AppText.caption(color: AppColors.textPrimary).copyWith(fontWeight: FontWeight.w600)),
              ],
            ),
          ),
      ],
    );
  }
}

class _Reassurance extends StatelessWidget {
  const _Reassurance();

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: AppColors.bannerTint,
        borderRadius: BorderRadius.circular(AppRadii.card),
      ),
      child: Row(
        children: [
          Icon(Icons.lock_clock_rounded, size: 20, color: AppColors.primaryDark),
          const SizedBox(width: 12),
          Expanded(
            child: Text(
              'No commitment. Cancel anytime from Settings and keep Premium until your billing period ends.',
              style: AppText.caption(color: AppColors.primaryDark),
            ),
          ),
        ],
      ),
    );
  }
}

class _BottomCta extends StatelessWidget {
  final bool isPremium;

  /// The selected tile IS the subscriber's active plan.
  final bool currentPlan;

  /// The selected tile is a DIFFERENT plan the subscriber can switch to.
  final bool canSwitch;
  final ResolvedSku sku;
  final bool busy;
  final bool billingEnabled;
  final bool canBuy;
  final bool restoreAvailable;
  final VoidCallback? onPressed;
  final VoidCallback? onRestore;
  final VoidCallback onRetry;

  const _BottomCta({
    required this.isPremium,
    required this.currentPlan,
    required this.canSwitch,
    required this.sku,
    required this.busy,
    required this.billingEnabled,
    required this.canBuy,
    required this.restoreAvailable,
    required this.onPressed,
    required this.onRestore,
    required this.onRetry,
  });

  @override
  Widget build(BuildContext context) {
    final priceLine = isPremium
        ? (canSwitch
            ? '${sku.price} ${_periodLabel(sku.sku.packageKey)} · switches instantly, prorated'
            : "You're on Premium — thank you")
        : !billingEnabled
            ? 'Premium is not available just yet'
            : !canBuy
                ? 'This plan is unavailable right now'
                : '${sku.price} ${_periodLabel(sku.sku.packageKey)} · cancel anytime';

    return Container(
      decoration: BoxDecoration(
        color: AppColors.surface,
        border: Border(top: BorderSide(color: AppColors.borderSubtle)),
        boxShadow: [auroraGlow(AppColors.accentIndigo, opacity: 0.08, blur: 22, offset: const Offset(0, -6))],
      ),
      child: SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Row(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Icon(
                    isPremium ? Icons.verified_rounded : Icons.lock_open_rounded,
                    size: 15,
                    color: AppColors.textSecondary,
                  ),
                  const SizedBox(width: 6),
                  Text(priceLine, style: AppText.caption()),
                ],
              ),
              const SizedBox(height: 10),
              GradientButton(
                label: busy
                    ? 'Please wait…'
                    : isPremium
                        ? (canSwitch
                            ? 'Switch plan'
                            : currentPlan
                                ? 'Current plan'
                                : 'Premium active')
                        : billingEnabled && !canBuy
                            ? 'Try again'
                            : 'Start Premium',
                icon: isPremium
                    ? (canSwitch ? Icons.swap_horiz_rounded : Icons.check_rounded)
                    : billingEnabled && !canBuy
                        ? Icons.refresh_rounded
                        : Icons.workspace_premium_rounded,
                // When the store failed to resolve, the button retries instead
                // of dead-ending — a paywall that can never recover for the
                // life of the process is lost revenue, not a safe failure.
                onPressed: busy
                    ? null
                    : isPremium
                        ? (canSwitch ? onPressed : null)
                        : (billingEnabled && !canBuy ? onRetry : onPressed),
              ),
              // Required for anyone reinstalling or switching device: their
              // purchase is live at Google but this install knows nothing
              // about it until a restore triggers the server reconcile. NOT
              // gated on billingEnabled: the kill switch stops NEW money, but
              // recovering an existing purchase must always be possible.
              if (!isPremium && restoreAvailable)
                TextButton(
                  onPressed: onRestore,
                  child: Text('Restore purchases', style: AppText.caption()),
                ),
            ],
          ),
        ),
      ),
    );
  }
}
