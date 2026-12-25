import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/buttons.dart';

/// Blocking boot gate shown when the running build is below the server's minimum
/// supported build. By default there is no dismiss — the only action is to
/// update. When the admin marks the update [skippable], a "Later" affordance is
/// shown that invokes [onSkip] to fall through for this session.
class UpdateRequiredScreen extends StatelessWidget {
  final String storeUrl;
  final String message;
  final bool skippable;
  final VoidCallback? onSkip;
  const UpdateRequiredScreen({
    super.key,
    required this.storeUrl,
    required this.message,
    this.skippable = false,
    this.onSkip,
  });

  Future<void> _openStore(BuildContext context) async {
    if (storeUrl.isEmpty) return;
    try {
      final ok = await launchUrl(Uri.parse(storeUrl), mode: LaunchMode.externalApplication);
      if (!ok && context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not open the store')));
      }
    } catch (_) {
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not open the store')));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return PopScope(
      canPop: false, // hard gate — back can't escape it
      child: AuroraBackground(
        child: Scaffold(
          backgroundColor: Colors.transparent,
          body: SafeArea(
            child: Center(
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 28),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Container(
                      width: 72,
                      height: 72,
                      decoration: BoxDecoration(
                        borderRadius: BorderRadius.circular(20),
                        gradient: AppGradients.fab,
                        boxShadow: [auroraGlow(AppColors.accentCyan, opacity: 0.4, blur: 26)],
                      ),
                      child: const Icon(Icons.system_update_rounded, color: AppColors.textOnAccent, size: 38),
                    ),
                    const SizedBox(height: 22),
                    Text('Update ByteBox', style: AppText.h1(), textAlign: TextAlign.center),
                    const SizedBox(height: 10),
                    Text(
                      message.isNotEmpty ? message : 'A new version is required to keep backing up safely.',
                      style: AppText.body(color: AppColors.textSecondary),
                      textAlign: TextAlign.center,
                    ),
                    const SizedBox(height: 28),
                    GradientButton(
                      label: 'Update now',
                      icon: Icons.download_rounded,
                      onPressed: storeUrl.isEmpty ? null : () => _openStore(context),
                    ),
                    if (skippable && onSkip != null) ...[
                      const SizedBox(height: 10),
                      TextButton(
                        onPressed: onSkip,
                        child: Text('Later', style: AppText.body(color: AppColors.textSecondary)),
                      ),
                    ],
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
