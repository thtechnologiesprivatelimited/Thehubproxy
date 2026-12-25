import 'package:flutter/material.dart';

import 'package:bytebox_app/theme/tokens.dart';
import 'package:bytebox_app/theme/typography.dart';
import 'package:bytebox_app/widgets/buttons.dart';

/// First-launch privacy agreement. A single white card floats on a dim scrim:
/// ByteBox mark, a clear promise, three plain-English commitments, the small
/// print, and one blue CTA.
///
/// ⚠️ The copy here must stay TRUE of the shipped build. This card used to
/// promise "No ads, no trackers / No third-party advertising or tracking. Ever."
/// while the same build shipped `google_mobile_ads` and rendered an AdMob banner
/// on the Home and Files tabs. That is a false statement the user is asked to
/// agree to, and it contradicts the Play Data safety declaration. If the ad
/// setup changes, change this text with it.
///
/// Persistence ("show once") is the caller's job; this widget only renders the
/// UI and calls [onAccept] when the user agrees.
class ConsentScreen extends StatelessWidget {
  /// Invoked when the user taps "Agree & Continue".
  final VoidCallback onAccept;

  const ConsentScreen({super.key, required this.onAccept});

  @override
  Widget build(BuildContext context) {
    return Material(
      // Dim scrim over whatever is behind it.
      color: const Color(0xCC0B1220),
      child: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 28),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Container(
                padding: const EdgeInsets.fromLTRB(24, 28, 24, 22),
                decoration: BoxDecoration(
                  color: AppColors.surface,
                  borderRadius: BorderRadius.circular(AppRadii.sheet),
                  border: Border.all(color: AppColors.borderSubtle, width: 1),
                  boxShadow: [cardShadow],
                ),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    // Brand mark.
                    Center(child: _BrandBadge()),
                    const SizedBox(height: 20),

                    // Title.
                    Text(
                      'Your files, kept private',
                      textAlign: TextAlign.center,
                      style: AppText.h2(),
                    ),
                    const SizedBox(height: 8),
                    Text(
                      'A quick word on how ByteBox treats your data before you start.',
                      textAlign: TextAlign.center,
                      style: AppText.body(color: AppColors.textSecondary),
                    ),
                    const SizedBox(height: 22),

                    // Three commitments.
                    const _CommitmentRow(
                      icon: Icons.lock_outline_rounded,
                      title: 'Encrypted transfer and storage',
                      detail: 'Your data is never sold or leaked.',
                    ),
                    const SizedBox(height: 14),
                    const _CommitmentRow(
                      icon: Icons.photo_library_outlined,
                      title: 'Only what you choose',
                      detail: 'We access photos and files you pick to back up.',
                    ),
                    const SizedBox(height: 14),
                    const _CommitmentRow(
                      icon: Icons.visibility_off_outlined,
                      title: 'Your files stay yours',
                      detail:
                          'We never sell your data. Ads in the free plan are never '
                          'based on what you store.',
                    ),
                    const SizedBox(height: 22),

                    // Small print with styled (non-launching) Terms / Privacy.
                    Text.rich(
                      TextSpan(
                        style: AppText.caption(color: AppColors.textTertiary),
                        children: [
                          const TextSpan(text: 'By continuing you agree to our '),
                          TextSpan(text: 'Terms', style: _linkStyle),
                          const TextSpan(text: ' and '),
                          TextSpan(text: 'Privacy Policy', style: _linkStyle),
                          const TextSpan(text: '.'),
                        ],
                      ),
                      textAlign: TextAlign.center,
                    ),
                    const SizedBox(height: 18),

                    // Primary CTA.
                    GradientButton(
                      label: 'Agree & Continue',
                      icon: Icons.check_rounded,
                      onPressed: onAccept,
                    ),
                    const SizedBox(height: 6),

                    // Subtle policy link.
                    Center(
                      child: TextButton(
                        onPressed: () {},
                        style: TextButton.styleFrom(
                          foregroundColor: AppColors.primary,
                          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                          tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                        ),
                        child: Text(
                          'Privacy Policy',
                          style: AppText.caption(color: AppColors.primary)
                              .copyWith(fontWeight: FontWeight.w600),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  static final TextStyle _linkStyle = AppText.caption(color: AppColors.primary)
      .copyWith(fontWeight: FontWeight.w700);
}

/// The blue circular ByteBox mark at the top of the card.
class _BrandBadge extends StatelessWidget {
  @override
  Widget build(BuildContext context) {
    return Container(
      width: 64,
      height: 64,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        gradient: AppGradients.fab,
        boxShadow: [auroraGlow(AppColors.primary, opacity: 0.22, blur: 22)],
      ),
      child: const Icon(
        Icons.cloud_done_rounded,
        color: AppColors.textOnAccent,
        size: 32,
      ),
    );
  }
}

/// One privacy commitment: a light-blue icon chip, a bold line, a soft detail.
class _CommitmentRow extends StatelessWidget {
  final IconData icon;
  final String title;
  final String detail;

  const _CommitmentRow({
    required this.icon,
    required this.title,
    required this.detail,
  });

  @override
  Widget build(BuildContext context) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Container(
          width: 40,
          height: 40,
          decoration: BoxDecoration(
            color: AppColors.bannerTint,
            borderRadius: BorderRadius.circular(AppRadii.chip),
          ),
          child: Icon(icon, color: AppColors.primary, size: 20),
        ),
        const SizedBox(width: 14),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(title, style: AppText.title()),
              const SizedBox(height: 2),
              Text(
                detail,
                style: AppText.caption(color: AppColors.textSecondary),
              ),
            ],
          ),
        ),
      ],
    );
  }
}
