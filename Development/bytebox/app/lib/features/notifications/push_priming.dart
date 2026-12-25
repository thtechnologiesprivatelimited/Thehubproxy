import 'package:flutter/material.dart';

import '../../theme/tokens.dart';
import '../../theme/typography.dart';

/// Shows the pre-permission sheet and reports whether the user opted in.
///
/// Pure UI: every decision about *whether* to show it lives in [PushAsk], which
/// owns the OS state, the caps and the cooldowns. Kept separate so the copy can
/// change without touching the ask policy and vice versa.
///
/// [toSettings] switches the wording for users whose Android dialog is already
/// spent — for them "Turn on notifications" leads to the system settings page,
/// not to a prompt, and saying so is the difference between a working CTA and
/// one that appears to do nothing.
Future<bool> showPushPrimingSheet(BuildContext context,
    {bool toSettings = false, String? title, String? subtitle, bool showBonus = false}) async {
  return await showModalBottomSheet<bool>(
        context: context,
        backgroundColor: Colors.transparent,
        isScrollControlled: true,
        builder: (_) => _PrimingSheet(
            toSettings: toSettings, title: title, subtitle: subtitle, showBonus: showBonus),
      ) ??
      false;
}

class _PrimingSheet extends StatelessWidget {
  /// True when Android's prompt is already spent, so the CTA opens system
  /// settings instead. Same sheet, honest wording.
  final bool toSettings;
  // Moment-specific copy from PushAsk._copyFor; null = the default lines.
  final String? title;
  final String? subtitle;
  // Show the one-time +5 GB line (only while the account hasn't claimed it).
  final bool showBonus;
  const _PrimingSheet({this.toSettings = false, this.title, this.subtitle, this.showBonus = false});

  @override
  Widget build(BuildContext context) {
    Widget point(IconData icon, String text) => Padding(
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
                decoration: BoxDecoration(
                  color: AppColors.borderGlass,
                  borderRadius: BorderRadius.circular(2),
                ),
              ),
            ),
            Row(children: [
              Container(
                width: 46,
                height: 46,
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  gradient: AppGradients.button,
                  borderRadius: BorderRadius.circular(14),
                ),
                child: const Icon(Icons.notifications_active_rounded,
                    color: Colors.white, size: 26),
              ),
              const SizedBox(width: 13),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      toSettings
                          ? 'Notifications are off'
                          : (title ?? 'Know when something lands'),
                      style: AppText.h2(),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      toSettings
                          ? 'Takes two taps in Settings'
                          : (subtitle ?? 'You pick what you hear about'),
                      style: AppText.caption(),
                    ),
                  ],
                ),
              ),
            ]),
            const SizedBox(height: 20),
            if (showBonus)
              point(Icons.redeem_rounded, '+5 GB free storage when you turn on'),
            point(Icons.play_circle_outline_rounded, 'New videos in the channels you follow'),
            point(Icons.chat_bubble_outline_rounded, 'Replies and messages sent to you'),
            point(Icons.tune_rounded, 'Turn any of it off from Settings, any time'),
            const SizedBox(height: 18),
            FilledButton(
              onPressed: () => Navigator.of(context).pop(true),
              style: FilledButton.styleFrom(
                backgroundColor: AppColors.primary,
                padding: const EdgeInsets.symmetric(vertical: 14),
              ),
              child: Text(toSettings ? 'Open settings' : 'Turn on notifications'),
            ),
            const SizedBox(height: 6),
            TextButton(
              onPressed: () => Navigator.of(context).pop(false),
              child: Text('Not now', style: AppText.caption()),
            ),
          ],
        ),
      ),
    );
  }
}
