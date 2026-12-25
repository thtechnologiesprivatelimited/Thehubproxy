import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:share_plus/share_plus.dart';

import '../../core/analytics.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/glass.dart';
import '../files/files_providers.dart';
import '../share/share_link.dart';

class ReferralScreen extends ConsumerWidget {
  const ReferralScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final stats = ref.watch(referralProvider);
    return AuroraScaffold(
      appBar: AppBar(title: Text('Invite & Earn', style: AppText.title())),
      body: stats.when(
        loading: () => const Center(child: CircularProgressIndicator(color: AppColors.primary)),
        error: (e, _) => Center(child: Text('Could not load referrals', style: AppText.body(color: AppColors.textSecondary))),
        data: (s) => ListView(
          padding: const EdgeInsets.fromLTRB(20, 16, 20, 40),
          children: [
            _Hero(reward: s.rewardBytes),
            const SizedBox(height: 18),
            _CodeCard(stats: s),
            const SizedBox(height: 18),
            Row(
              children: [
                Expanded(child: _StatTile(label: 'Friends invited', value: '${s.invited}', icon: Icons.group_rounded)),
                const SizedBox(width: 12),
                Expanded(child: _StatTile(label: 'Storage earned', value: formatBytes(s.earnedBytes), icon: Icons.cloud_done_rounded)),
              ],
            ),
            const SizedBox(height: 22),
            const SectionEyebrow('HOW IT WORKS'),
            _step(1, 'Share your code', 'Send your code or link to a friend.'),
            _step(2, 'They sign up', 'Your friend creates a ByteBox account with your code.'),
            _step(3, 'You both earn', 'You each get ${formatBytes(s.rewardBytes)} of bonus storage, instantly.'),
          ],
        ),
      ),
    );
  }

  Widget _step(int n, String title, String body) => Padding(
        padding: const EdgeInsets.only(bottom: 10),
        child: SolidCard(
          padding: const EdgeInsets.all(14),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Container(
                width: 28,
                height: 28,
                alignment: Alignment.center,
                decoration: const BoxDecoration(shape: BoxShape.circle, gradient: AppGradients.button),
                child: Text('$n', style: AppText.number(13, weight: FontWeight.w700, color: AppColors.textOnAccent)),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(title, style: AppText.title()),
                    const SizedBox(height: 2),
                    Text(body, style: AppText.caption()),
                  ],
                ),
              ),
            ],
          ),
        ),
      );
}

class _Hero extends StatelessWidget {
  final int reward;
  const _Hero({required this.reward});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(22),
      decoration: BoxDecoration(
        gradient: AppGradients.aurora,
        borderRadius: BorderRadius.circular(AppRadii.card),
        boxShadow: [auroraGlow(AppColors.accentIndigo, opacity: 0.22, blur: 24)],
      ),
      child: Column(
        children: [
          const Icon(Icons.card_giftcard_rounded, color: Colors.white, size: 40),
          const SizedBox(height: 12),
          Text('Give ${formatBytes(reward)}, get ${formatBytes(reward)}', style: AppText.h2(color: AppColors.textOnAccent), textAlign: TextAlign.center),
          const SizedBox(height: 6),
          Text('Invite friends to ByteBox and you both win free storage.',
              style: AppText.body(color: Colors.white.withValues(alpha: 0.92)), textAlign: TextAlign.center),
        ],
      ),
    );
  }
}

class _CodeCard extends StatelessWidget {
  final ReferralStats stats;
  const _CodeCard({required this.stats});

  @override
  Widget build(BuildContext context) {
    return GlassCard(
      padding: const EdgeInsets.all(18),
      child: Column(
        children: [
          Text('YOUR REFERRAL CODE', style: AppText.overline()),
          const SizedBox(height: 10),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 12),
            decoration: BoxDecoration(
              color: AppColors.bannerTint,
              borderRadius: BorderRadius.circular(AppRadii.chip),
              border: Border.all(color: AppColors.primary.withValues(alpha: 0.18)),
            ),
            child: Text(
              stats.code.isEmpty ? '••••••' : stats.code,
              style: AppText.number(26, weight: FontWeight.w700, color: AppColors.primary, spacing: 3),
            ),
          ),
          const SizedBox(height: 16),
          Row(
            children: [
              Expanded(
                child: _OutlineButton(
                  icon: Icons.copy_rounded,
                  label: 'Copy code',
                  onTap: () async {
                    ProviderScope.containerOf(context, listen: false).read(analyticsProvider).referralCodeCopied();
                    await Clipboard.setData(ClipboardData(text: stats.code));
                    if (!context.mounted) return;
                    ScaffoldMessenger.of(context)
                      ..clearSnackBars()
                      ..showSnackBar(const SnackBar(content: Text('Code copied')));
                  },
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: _FillButton(
                  icon: Icons.ios_share_rounded,
                  label: 'Share link',
                  onTap: () {
                    ProviderScope.containerOf(context, listen: false).read(analyticsProvider).referralShared();
                    final origin = shareOriginFrom(context);
                    final msg = stats.shareUrl.isNotEmpty
                        ? 'Join me on ByteBox and get free cloud storage: ${stats.shareUrl}'
                        : 'Join me on ByteBox with my code ${stats.code}';
                    Share.share(msg, subject: 'Join me on ByteBox', sharePositionOrigin: origin);
                  },
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _StatTile extends StatelessWidget {
  final String label;
  final String value;
  final IconData icon;
  const _StatTile({required this.label, required this.value, required this.icon});

  @override
  Widget build(BuildContext context) {
    return SolidCard(
      padding: const EdgeInsets.all(16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, color: AppColors.primary, size: 20),
          const SizedBox(height: 10),
          Text(value, style: AppText.number(20, weight: FontWeight.w700)),
          const SizedBox(height: 2),
          Text(label, style: AppText.caption()),
        ],
      ),
    );
  }
}

class _OutlineButton extends StatelessWidget {
  final IconData icon;
  final String label;
  final VoidCallback onTap;
  const _OutlineButton({required this.icon, required this.label, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Colors.transparent,
      child: InkWell(
        borderRadius: BorderRadius.circular(AppRadii.button),
        onTap: onTap,
        child: Container(
          height: 46,
          alignment: Alignment.center,
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(AppRadii.button),
            border: Border.all(color: AppColors.primary.withValues(alpha: 0.32)),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(icon, size: 17, color: AppColors.primary),
              const SizedBox(width: 7),
              Text(label, style: AppText.body(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700)),
            ],
          ),
        ),
      ),
    );
  }
}

class _FillButton extends StatelessWidget {
  final IconData icon;
  final String label;
  final VoidCallback onTap;
  const _FillButton({required this.icon, required this.label, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      child: Container(
        height: 46,
        alignment: Alignment.center,
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(AppRadii.button),
          gradient: AppGradients.button,
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 17, color: AppColors.textOnAccent),
            const SizedBox(width: 7),
            Text(label, style: AppText.body(color: AppColors.textOnAccent).copyWith(fontWeight: FontWeight.w700)),
          ],
        ),
      ),
    );
  }
}
