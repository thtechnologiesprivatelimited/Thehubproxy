import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/analytics.dart';
import '../../core/session.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/buttons.dart';
import '../../widgets/glass.dart';
import '../files/files_providers.dart';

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
  (Icons.lock_outline_rounded, 'Zero-knowledge'),
];

class PricingScreen extends ConsumerStatefulWidget {
  /// Where the paywall was opened from (for the upgrade-intent funnel).
  final String source;
  const PricingScreen({super.key, this.source = 'unknown'});

  @override
  ConsumerState<PricingScreen> createState() => _PricingScreenState();
}

class _PricingScreenState extends ConsumerState<PricingScreen> {
  // 0 = Monthly, 1 = Yearly (default to Yearly — the best value).
  int _selected = 1;

  // Furthest point reached in the funnel, for the abandonment event on leave.
  String _furthest = 'viewed';
  bool _purchased = false;
  // Captured in initState so dispose() never touches `ref` during teardown
  // (Riverpod disallows ref use in dispose — the dismissed event was lost).
  late final Analytics _analytics = ref.read(analyticsProvider);

  @override
  void initState() {
    super.initState();
    // Top of the upgrade-intent funnel.
    _analytics.pricingViewed(widget.source);
  }

  @override
  void dispose() {
    // Billing is still a stub, so leaving the paywall = abandonment. Record how
    // far they got, so the funnel shows exactly where upgrade interest leaks.
    if (!_purchased) {
      _analytics.pricingDismissed(_furthest);
    }
    super.dispose();
  }

  void _startPremium() {
    // Upgrade intent — the conversion signal even while checkout is a stub.
    _furthest = 'tapped';
    _analytics.pricingStartTapped();
    ScaffoldMessenger.of(context)
      ..clearSnackBars()
      ..showSnackBar(
        const SnackBar(
          behavior: SnackBarBehavior.floating,
          backgroundColor: AppColors.primaryDark,
          content: Text('Billing coming soon — secure checkout opens here'),
        ),
      );
  }

  @override
  Widget build(BuildContext context) {
    final plans = ref.watch(plansProvider);
    final user = ref.watch(sessionProvider).user;
    final isPremium = user?.isPremium ?? false;
    final topPad = MediaQuery.of(context).padding.top;

    // Resolve the monthly premium price from real plan data when available.
    final premiumPlan = plans.maybeWhen(
      data: (list) => list.where((p) => p.id != 'free').isNotEmpty
          ? list.firstWhere((p) => p.id != 'free')
          : null,
      orElse: () => null,
    );
    final monthlyInr = premiumPlan == null ? 149 : (premiumPlan.priceInr / 100).round();
    // Yearly = 50% off the equivalent 12 months, rounded to a clean figure.
    final yearlyInr = (monthlyInr * 12 * 0.5).round();
    final yearlyPerMonth = (yearlyInr / 12);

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
                  selected: _selected,
                  monthlyInr: monthlyInr,
                  yearlyInr: yearlyInr,
                  yearlyPerMonth: yearlyPerMonth,
                  onSelect: (i) {
                    setState(() => _selected = i);
                    if (_furthest == 'viewed') _furthest = 'selected';
                    _analytics.pricingPlanSelected(i == 1 ? 'yearly' : 'monthly');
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
          // Bottom CTA — the big blue Start Premium action.
          _BottomCta(
            isPremium: isPremium,
            selected: _selected,
            monthlyInr: monthlyInr,
            yearlyInr: yearlyInr,
            onPressed: isPremium ? null : _startPremium,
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
              const Icon(Icons.workspace_premium_rounded, size: 16, color: AppColors.primary),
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
            child: const Icon(Icons.close_rounded, size: 20, color: AppColors.textSecondary),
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

class _PlanSelector extends StatelessWidget {
  final int selected;
  final int monthlyInr;
  final int yearlyInr;
  final double yearlyPerMonth;
  final ValueChanged<int> onSelect;

  const _PlanSelector({
    required this.selected,
    required this.monthlyInr,
    required this.yearlyInr,
    required this.yearlyPerMonth,
    required this.onSelect,
  });

  @override
  Widget build(BuildContext context) {
    return IntrinsicHeight(
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Expanded(
            child: _PlanTile(
              title: 'Monthly',
              price: '₹$monthlyInr',
              period: 'per month',
              sub: 'Billed monthly',
              selected: selected == 0,
              onTap: () => onSelect(0),
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: _PlanTile(
              title: 'Yearly',
              price: '₹$yearlyInr',
              period: 'per year',
              sub: '₹${yearlyPerMonth.toStringAsFixed(0)}/mo · billed annually',
              badge: 'BEST VALUE · SAVE 50%',
              selected: selected == 1,
              onTap: () => onSelect(1),
            ),
          ),
        ],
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
          boxShadow: selected ? [auroraGlow(AppColors.primary, opacity: 0.16, blur: 18)] : const [cardShadow],
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Expanded(child: Text(title, style: AppText.title())),
                Icon(
                  selected ? Icons.check_circle_rounded : Icons.circle_outlined,
                  size: 20,
                  color: selected ? AppColors.primary : AppColors.textTertiary,
                ),
              ],
            ),
            const SizedBox(height: 10),
            Row(
              crossAxisAlignment: CrossAxisAlignment.baseline,
              textBaseline: TextBaseline.alphabetic,
              children: [
                Flexible(child: Text(price, style: AppText.number(24, weight: FontWeight.w700))),
                const SizedBox(width: 4),
                Flexible(child: Text(period, style: AppText.caption())),
              ],
            ),
            const SizedBox(height: 6),
            Text(sub, style: AppText.caption(color: AppColors.textTertiary)),
            if (badge != null) ...[
              const SizedBox(height: 12),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 5),
                decoration: BoxDecoration(
                  gradient: AppGradients.button,
                  borderRadius: BorderRadius.circular(AppRadii.chip),
                ),
                child: Text(
                  badge!,
                  style: AppText.overline(color: AppColors.textOnAccent).copyWith(letterSpacing: 0.6),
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
              const Divider(height: 1, thickness: 1, color: AppColors.divider, indent: 58, endIndent: 12),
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
            decoration: const BoxDecoration(color: AppColors.primary, shape: BoxShape.circle),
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
          const Divider(height: 1, thickness: 1, color: AppColors.divider),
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
    return const Icon(Icons.remove_rounded, size: 18, color: AppColors.textTertiary);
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
          const Icon(Icons.lock_clock_rounded, size: 20, color: AppColors.primaryDark),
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
  final int selected;
  final int monthlyInr;
  final int yearlyInr;
  final VoidCallback? onPressed;

  const _BottomCta({
    required this.isPremium,
    required this.selected,
    required this.monthlyInr,
    required this.yearlyInr,
    required this.onPressed,
  });

  @override
  Widget build(BuildContext context) {
    final yearly = selected == 1;
    final priceLine = isPremium
        ? "You're on Premium — thank you"
        : yearly
            ? '₹$yearlyInr / year · save 50%'
            : '₹$monthlyInr / month · cancel anytime';

    return Container(
      decoration: BoxDecoration(
        color: AppColors.surface,
        border: const Border(top: BorderSide(color: AppColors.borderSubtle)),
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
                label: isPremium ? 'Premium active' : 'Start Premium',
                icon: isPremium ? Icons.check_rounded : Icons.workspace_premium_rounded,
                onPressed: onPressed,
              ),
            ],
          ),
        ),
      ),
    );
  }
}
