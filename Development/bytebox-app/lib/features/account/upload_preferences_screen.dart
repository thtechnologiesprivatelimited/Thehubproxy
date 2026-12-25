import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/glass.dart';
import '../upload/upload_prefs.dart';

/// Settings → Upload Preferences. Lets the user pick the default upload network
/// and whether to be asked before every upload. Mirrors the chooser shown at
/// upload time, so the two stay consistent.
class UploadPreferencesScreen extends ConsumerWidget {
  const UploadPreferencesScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final prefs = ref.watch(uploadPrefsProvider);
    final notifier = ref.read(uploadPrefsProvider.notifier);

    return AuroraScaffold(
      appBar: AppBar(title: Text('Upload Preferences', style: AppText.title())),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 40),
        children: [
          const SectionEyebrow('Network for uploads'),
          const SizedBox(height: 10),
          for (final option in UploadNetwork.values) ...[
            _NetworkRow(
              option: option,
              selected: prefs.network == option,
              onTap: () => notifier.setNetwork(option),
            ),
            const SizedBox(height: 10),
          ],
          const SizedBox(height: 14),
          SolidCard(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
            child: Row(
              children: [
                const Icon(Icons.live_help_outlined, size: 22, color: AppColors.primary),
                const SizedBox(width: 14),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text('Ask every time', style: AppText.body()),
                      const SizedBox(height: 2),
                      Text(
                        'Choose a network before each upload.',
                        style: AppText.caption(color: AppColors.textSecondary),
                      ),
                    ],
                  ),
                ),
                Switch(
                  value: !prefs.remember,
                  activeThumbColor: AppColors.primary,
                  onChanged: (askEveryTime) => notifier.setRemember(!askEveryTime),
                ),
              ],
            ),
          ),
          const SizedBox(height: 16),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 4),
            child: Text(
              'If the chosen network isn\'t available, uploads pause and wait — '
              'ByteBox never switches networks on its own.',
              style: AppText.caption(color: AppColors.textTertiary),
            ),
          ),
        ],
      ),
    );
  }
}

class _NetworkRow extends StatelessWidget {
  final UploadNetwork option;
  final bool selected;
  final VoidCallback onTap;
  const _NetworkRow({required this.option, required this.selected, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return SolidCard(
      onTap: onTap,
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
      child: Row(
        children: [
          Icon(option.icon, size: 22, color: selected ? AppColors.primary : AppColors.textSecondary),
          const SizedBox(width: 14),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(option.label, style: AppText.body()),
                const SizedBox(height: 2),
                Text(option.description, style: AppText.caption(color: AppColors.textSecondary)),
              ],
            ),
          ),
          const SizedBox(width: 8),
          Icon(
            selected ? Icons.radio_button_checked_rounded : Icons.radio_button_unchecked_rounded,
            size: 20,
            color: selected ? AppColors.primary : AppColors.textTertiary,
          ),
        ],
      ),
    );
  }
}
