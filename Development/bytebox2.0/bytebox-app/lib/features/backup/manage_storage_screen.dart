import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/models.dart' show formatBytes;
import '../../core/session.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/glass.dart';
import '../trash/trash_screen.dart';
import 'backup_controller.dart';

/// Manage Storage: the real cloud quota (total / used / free) with a utilization
/// bar, the device backup breakdown by category, and a path to free up space.
class ManageStorageScreen extends ConsumerWidget {
  const ManageStorageScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final user = ref.watch(sessionProvider).user;
    final s = ref.watch(backupProvider);

    final used = user?.usedBytes ?? 0;
    final quota = user?.quotaBytes ?? 0;
    final unlimited = user?.unlimited ?? false;
    final free = unlimited ? -1 : (quota - used).clamp(0, quota);
    final fraction = (unlimited || quota == 0) ? 0.04 : (used / quota).clamp(0.0, 1.0);

    return AuroraScaffold(
      appBar: AppBar(title: Text('Manage Storage', style: AppText.title())),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(20, 12, 20, 40),
        children: [
          GlassCard(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 18),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    const Icon(Icons.cloud_rounded, color: AppColors.primary, size: 20),
                    const SizedBox(width: 8),
                    Text('Cloud storage', style: AppText.title()),
                    const Spacer(),
                    Text(
                      unlimited ? 'Unlimited' : formatBytes(quota),
                      style: AppText.caption(color: AppColors.textSecondary),
                    ),
                  ],
                ),
                const SizedBox(height: 14),
                ClipRRect(
                  borderRadius: BorderRadius.circular(6),
                  child: LinearProgressIndicator(
                    value: fraction,
                    minHeight: 10,
                    backgroundColor: AppColors.primary.withValues(alpha: 0.10),
                    valueColor: const AlwaysStoppedAnimation<Color>(AppColors.primary),
                  ),
                ),
                const SizedBox(height: 14),
                Row(
                  children: [
                    _Metric(label: 'Used', value: formatBytes(used)),
                    _Metric(label: 'Free', value: unlimited ? 'Unlimited' : formatBytes(free)),
                    _Metric(
                      label: 'Total',
                      value: unlimited ? 'Unlimited' : formatBytes(quota),
                      last: true,
                    ),
                  ],
                ),
              ],
            ),
          ),
          const SizedBox(height: 24),
          const SectionEyebrow('Backup breakdown'),
          GlassCard(
            padding: EdgeInsets.zero,
            child: Column(
              children: [
                _row(Icons.photo_rounded, 'Photos', s.counts['photos'] ?? 0, on: s.photos),
                const _Hairline(),
                _row(Icons.movie_rounded, 'Videos', s.counts['videos'] ?? 0, on: s.videos),
                const _Hairline(),
                _row(Icons.crop_rounded, 'Screenshots', s.counts['screenshots'] ?? 0, on: s.screenshots),
                const _Hairline(),
                _row(Icons.music_note_rounded, 'Audio', s.counts['audio'] ?? 0, on: s.audio),
                const _Hairline(),
                _row(Icons.download_rounded, 'Downloads', s.counts['downloads'] ?? 0, on: s.downloads),
              ],
            ),
          ),
          const SizedBox(height: 8),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 4),
            child: Text(
              'Counts are items on this device in each category. Toggles on the Backup screen control what gets uploaded.',
              style: AppText.caption(color: AppColors.textTertiary),
            ),
          ),
          const SizedBox(height: 24),
          const SectionEyebrow('Free up space'),
          GlassCard(
            padding: EdgeInsets.zero,
            child: SolidCard(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
              onTap: () => Navigator.of(context).push(
                MaterialPageRoute(builder: (_) => const TrashScreen()),
              ),
              child: Row(
                children: [
                  const Icon(Icons.delete_outline_rounded, color: AppColors.primary, size: 22),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text('Empty Recycle Bin', style: AppText.title()),
                        const SizedBox(height: 2),
                        Text('Permanently remove deleted files to reclaim space.', style: AppText.caption()),
                      ],
                    ),
                  ),
                  const Icon(Icons.chevron_right_rounded, color: AppColors.textTertiary),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _row(IconData icon, String label, int count, {required bool on}) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
      child: Row(
        children: [
          Container(
            width: 38,
            height: 38,
            decoration: BoxDecoration(
              color: AppColors.primary.withValues(alpha: 0.10),
              borderRadius: BorderRadius.circular(11),
            ),
            child: Icon(icon, color: AppColors.primary, size: 19),
          ),
          const SizedBox(width: 12),
          Expanded(child: Text(label, style: AppText.title())),
          Text(
            count == 1 ? '1 item' : '$count items',
            style: AppText.caption(color: AppColors.textSecondary),
          ),
          const SizedBox(width: 8),
          Icon(
            on ? Icons.check_circle_rounded : Icons.remove_circle_outline_rounded,
            size: 16,
            color: on ? AppColors.success : AppColors.textTertiary,
          ),
        ],
      ),
    );
  }
}

class _Metric extends StatelessWidget {
  final String label;
  final String value;
  final bool last;
  const _Metric({required this.label, required this.value, this.last = false});

  @override
  Widget build(BuildContext context) {
    return Expanded(
      child: Column(
        crossAxisAlignment: last ? CrossAxisAlignment.end : CrossAxisAlignment.start,
        children: [
          Text(value, style: AppText.number(16, weight: FontWeight.w700)),
          const SizedBox(height: 2),
          Text(label, style: AppText.caption(color: AppColors.textSecondary)),
        ],
      ),
    );
  }
}

class _Hairline extends StatelessWidget {
  const _Hairline();
  @override
  Widget build(BuildContext context) => const Padding(
        padding: EdgeInsets.only(left: 64),
        child: Divider(height: 1, thickness: 1, color: AppColors.divider),
      );
}
