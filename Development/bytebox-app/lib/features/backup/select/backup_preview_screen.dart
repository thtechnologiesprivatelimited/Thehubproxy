import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:photo_manager/photo_manager.dart';

import '../../../core/models.dart' show formatBytes;
import '../../../core/session.dart';
import '../../../theme/tokens.dart';
import '../../../theme/typography.dart';
import '../../../widgets/buttons.dart';
import '../../../widgets/glass.dart';
import '../backup_controller.dart';
import 'backup_selection.dart';

/// Backup preview — the last step before a selection backup starts. Shows the
/// counts, total size, remaining cloud storage, an estimate, and the selected
/// items, so the user knows exactly what's about to happen.
class BackupPreviewScreen extends ConsumerWidget {
  const BackupPreviewScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final sel = ref.watch(backupSelectionProvider);
    final notifier = ref.read(backupSelectionProvider.notifier);
    final user = ref.watch(sessionProvider).user;

    final unlimited = user?.unlimited ?? false;
    final quota = user?.quotaBytes ?? 0;
    final used = user?.usedBytes ?? 0;
    final free = unlimited ? -1 : (quota - used).clamp(0, quota);
    final wontFit = !unlimited && !sel.sizing && sel.knownBytes > free;

    final assets = notifier.selectedAssets();
    final docs = notifier.selectedDocs();
    final strip = assets.take(24).toList();

    return Scaffold(
      backgroundColor: AppColors.canvas,
      appBar: AppBar(
        backgroundColor: AppColors.canvas,
        elevation: 0,
        scrolledUnderElevation: 0,
        title: Text('Backup preview', style: AppText.title()),
      ),
      body: SafeArea(
        top: false,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
          children: [
            // Count tiles.
            Row(
              children: [
                _CountTile(icon: Icons.photo_rounded, tint: AppColors.primary, value: sel.images, label: 'Images'),
                const SizedBox(width: 10),
                _CountTile(icon: Icons.movie_rounded, tint: AppColors.accentCyan, value: sel.videos, label: 'Videos'),
              ],
            ),
            const SizedBox(height: 10),
            Row(
              children: [
                _CountTile(icon: Icons.music_note_rounded, tint: AppColors.warning, value: sel.audios, label: 'Audio'),
                const SizedBox(width: 10),
                _CountTile(icon: Icons.insert_drive_file_rounded, tint: AppColors.success, value: sel.docs, label: 'Files'),
              ],
            ),
            const SizedBox(height: 16),

            // Size / storage / estimate.
            GlassCard(
              padding: const EdgeInsets.fromLTRB(16, 6, 16, 6),
              child: Column(
                children: [
                  _line(
                    Icons.data_usage_rounded,
                    'Total backup size',
                    sel.sizing ? '≈ ${formatBytes(sel.knownBytes)}…' : formatBytes(sel.knownBytes),
                  ),
                  const Divider(height: 1, thickness: 1, color: AppColors.divider),
                  _line(
                    Icons.cloud_outlined,
                    'Remaining storage',
                    unlimited ? 'Unlimited' : '${formatBytes(free)} free',
                    tint: wontFit ? AppColors.danger : null,
                  ),
                  const Divider(height: 1, thickness: 1, color: AppColors.divider),
                  _line(Icons.schedule_rounded, 'Estimated time', _estimate(sel)),
                ],
              ),
            ),
            if (wontFit) ...[
              const SizedBox(height: 10),
              _warning('This selection is larger than your remaining storage. Free up space or reduce the selection.'),
            ],
            const SizedBox(height: 8),
            Text(
              'Already-backed-up items are skipped automatically — the actual upload is usually smaller.',
              style: AppText.caption(color: AppColors.textTertiary),
            ),

            if (strip.isNotEmpty) ...[
              const SizedBox(height: 20),
              const SectionEyebrow('Selected media'),
              const SizedBox(height: 8),
              SizedBox(
                height: 72,
                child: ListView.separated(
                  scrollDirection: Axis.horizontal,
                  itemCount: strip.length + (assets.length > strip.length ? 1 : 0),
                  separatorBuilder: (_, _) => const SizedBox(width: 6),
                  itemBuilder: (_, i) {
                    if (i >= strip.length) {
                      return Container(
                        width: 72,
                        alignment: Alignment.center,
                        decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(8)),
                        child: Text('+${assets.length - strip.length}', style: AppText.body(color: AppColors.textSecondary)),
                      );
                    }
                    return _Thumb(asset: strip[i]);
                  },
                ),
              ),
            ],

            if (docs.isNotEmpty) ...[
              const SizedBox(height: 20),
              SectionEyebrow('Documents (${docs.length})'),
              const SizedBox(height: 8),
              for (final d in docs.take(50))
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 5),
                  child: Row(
                    children: [
                      const Icon(Icons.insert_drive_file_rounded, size: 18, color: AppColors.primary),
                      const SizedBox(width: 10),
                      Expanded(child: Text(d.name, style: AppText.body(), maxLines: 1, overflow: TextOverflow.ellipsis)),
                      Text(formatBytes(d.sizeBytes), style: AppText.caption(color: AppColors.textSecondary)),
                    ],
                  ),
                ),
              if (docs.length > 50)
                Padding(
                  padding: const EdgeInsets.only(top: 6),
                  child: Text('+${docs.length - 50} more', style: AppText.caption(color: AppColors.textSecondary)),
                ),
            ],
          ],
        ),
      ),
      bottomNavigationBar: SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
          child: GradientButton(
            label: 'Start backup · ${sel.totalCount}',
            icon: Icons.cloud_upload_rounded,
            onPressed: sel.isEmpty ? null : () => _start(context, ref),
          ),
        ),
      ),
    );
  }

  void _start(BuildContext context, WidgetRef ref) {
    final notifier = ref.read(backupSelectionProvider.notifier);
    final assets = notifier.selectedAssets();
    final docs = notifier.selectedDocs();
    notifier.clear();
    // Fire the backup; the Backup screen's orb reflects live progress.
    ref.read(backupProvider.notifier).backupSelected(assets, docs);
    // Pop the preview + selection screens, back to the Backup screen.
    Navigator.of(context)
      ..pop()
      ..pop();
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(content: Text('Backing up your selection…')),
    );
  }

  String _estimate(BackupSelectionState sel) {
    if (sel.sizing) return 'Calculating…';
    if (sel.knownBytes <= 0) return '—';
    // Rough: ~4 MB/s effective upload (before dedup skips reduce it further).
    final secs = sel.knownBytes / (4 * 1024 * 1024);
    if (secs < 60) return '~${secs.ceil()}s';
    if (secs < 3600) return '~${(secs / 60).ceil()} min';
    return '~${(secs / 3600).toStringAsFixed(1)} hr';
  }

  Widget _line(IconData icon, String label, String value, {Color? tint}) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 12),
      child: Row(
        children: [
          Icon(icon, size: 18, color: tint ?? AppColors.primary),
          const SizedBox(width: 12),
          Expanded(child: Text(label, style: AppText.body())),
          Text(value, style: AppText.title(color: tint ?? AppColors.textPrimary).copyWith(fontWeight: FontWeight.w700)),
        ],
      ),
    );
  }

  Widget _warning(String text) {
    return Container(
      padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
      decoration: BoxDecoration(
        color: AppColors.danger.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(AppRadii.card),
        border: Border.all(color: AppColors.danger.withValues(alpha: 0.22)),
      ),
      child: Row(
        children: [
          const Icon(Icons.warning_amber_rounded, color: AppColors.danger, size: 18),
          const SizedBox(width: 10),
          Expanded(child: Text(text, style: AppText.caption(color: AppColors.danger))),
        ],
      ),
    );
  }
}

class _CountTile extends StatelessWidget {
  final IconData icon;
  final Color tint;
  final int value;
  final String label;
  const _CountTile({required this.icon, required this.tint, required this.value, required this.label});

  @override
  Widget build(BuildContext context) {
    return Expanded(
      child: GlassCard(
        padding: const EdgeInsets.fromLTRB(12, 12, 12, 12),
        child: Row(
          children: [
            Container(
              width: 34,
              height: 34,
              decoration: BoxDecoration(color: tint.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(9)),
              child: Icon(icon, color: tint, size: 18),
            ),
            const SizedBox(width: 10),
            Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('$value', style: AppText.number(18, weight: FontWeight.w700)),
                Text(label, style: AppText.caption(color: AppColors.textSecondary)),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _Thumb extends StatelessWidget {
  final AssetEntity asset;
  const _Thumb({required this.asset});

  @override
  Widget build(BuildContext context) {
    return ClipRRect(
      borderRadius: BorderRadius.circular(8),
      child: SizedBox(
        width: 72,
        height: 72,
        child: FutureBuilder<Uint8List?>(
          future: asset.thumbnailDataWithSize(const ThumbnailSize.square(160)),
          builder: (_, snap) => snap.data == null
              ? Container(color: AppColors.divider)
              : Image.memory(snap.data!, fit: BoxFit.cover, gaplessPlayback: true),
        ),
      ),
    );
  }
}
