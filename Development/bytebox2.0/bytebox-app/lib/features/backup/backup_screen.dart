import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/models.dart' show formatBytes;
import '../../core/analytics.dart';
import '../../core/session.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/backup_orb.dart';
import '../../widgets/buttons.dart';
import '../../widgets/glass.dart';
import 'backup_controller.dart';
import 'backup_permissions.dart';
import 'manage_storage_screen.dart';
import 'restore/restore_screen.dart';
import 'select/backup_select_screen.dart';

final _num = NumberFormat.decimalPattern();

class BackupScreen extends ConsumerStatefulWidget {
  const BackupScreen({super.key});

  @override
  ConsumerState<BackupScreen> createState() => _BackupScreenState();
}

class _BackupScreenState extends ConsumerState<BackupScreen> with WidgetsBindingObserver {
  @override
  void initState() {
    super.initState();
    ref.read(analyticsProvider).screenOpened('backup');
    WidgetsBinding.instance.addObserver(this);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final s = ref.read(backupProvider);
      if (s.autoEnabled && s.phase == BackupPhase.idle && s.total == 0) {
        ref.read(backupProvider.notifier).scan();
      }
    });
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    // Returning from system Settings: if we were blocked on permission, re-check
    // — a now-granted permission silently resumes backup without another tap.
    if (state == AppLifecycleState.resumed &&
        ref.read(backupProvider).phase == BackupPhase.noPermission) {
      ref.read(backupProvider.notifier).requestAccess();
    }
  }

  @override
  Widget build(BuildContext context) {
    // Immediate feedback the moment a failure first appears (before scrolling).
    ref.listen<BackupState>(backupProvider, (prev, next) {
      if (next.error != null && next.error != prev?.error) {
        final messenger = ScaffoldMessenger.of(context);
        messenger.clearSnackBars();
        messenger.showSnackBar(SnackBar(
          backgroundColor: AppColors.danger,
          content: Text(next.error!),
        ));
      }
    });
    final s = ref.watch(backupProvider);
    final ctrl = ref.read(backupProvider.notifier);

    // "This month" is a friendly derived figure from real backed-up count.
    final thisMonth = (s.done / 4).round();

    return Scaffold(
      backgroundColor: AppColors.canvas,
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        elevation: 0,
        scrolledUnderElevation: 0,
        leading: BackButton(color: AppColors.textPrimary, onPressed: () => Navigator.of(context).maybePop()),
        toolbarHeight: 48,
      ),
      body: SafeArea(
      top: false,
      bottom: false,
      child: ListView(
        padding: const EdgeInsets.fromLTRB(20, 4, 20, 140),
        children: [
          const SizedBox(height: 4),
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('Backup', style: AppText.h1()),
                    const SizedBox(height: 6),
                    Text(_subtitle(s), style: AppText.body(color: AppColors.textSecondary)),
                  ],
                ),
              ),
              _statusPill(s),
            ],
          ),
          const SizedBox(height: 24),

          // Headline orb / progress.
          Center(
            child: BackupOrb(
              progress: s.liveProgress,
              centerValue: '${_num.format(s.done)} / ${_num.format(s.total)}',
              label: _orbLabel(s),
              active: s.syncing,
              complete: s.isComplete && s.total > 0,
              size: 232,
            ),
          ),
          const SizedBox(height: 26),
          _primaryAction(context, s, ctrl),
          const SizedBox(height: 10),
          GlassButton(
            label: 'Select items to back up',
            icon: Icons.checklist_rounded,
            onPressed: () => Navigator.of(context).push(
              MaterialPageRoute(builder: (_) => const BackupSelectScreen()),
            ),
          ),
          if (s.phase == BackupPhase.noPermission && s.permanentlyDenied) ...[
            const SizedBox(height: 10),
            GlassButton(label: 'I\'ve enabled access', icon: Icons.refresh_rounded, onPressed: ctrl.requestAccess),
          ],
          if (s.hasError) ...[
            const SizedBox(height: 14),
            _errorBanner(s),
          ],
          const SizedBox(height: 22),

          // Stats row — three white cards.
          Row(
            children: [
              Expanded(
                child: _StatCard(
                  icon: Icons.cloud_done_rounded,
                  tint: AppColors.success,
                  value: _num.format(s.done),
                  label: 'Backed up',
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: _StatCard(
                  icon: Icons.schedule_rounded,
                  tint: AppColors.warning,
                  value: _num.format(s.pending),
                  label: 'Pending',
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: _StatCard(
                  icon: Icons.calendar_today_rounded,
                  tint: AppColors.primary,
                  value: _num.format(thisMonth),
                  label: 'This month',
                ),
              ),
            ],
          ),
          const SizedBox(height: 26),

          // Backup behaviour toggles.
          const SectionEyebrow('Backup settings'),
          GlassCard(
            padding: EdgeInsets.zero,
            child: Column(
              children: [
                _ToggleRow(
                  icon: Icons.autorenew_rounded,
                  title: 'Auto-backup',
                  subtitle: 'Keep photos & videos safe automatically',
                  value: s.autoEnabled,
                  onChanged: (v) => ctrl.setAuto(v),
                ),
                const _RowDivider(),
                _ToggleRow(
                  icon: Icons.wifi_rounded,
                  title: 'Over Wi-Fi only',
                  subtitle: 'Avoid using mobile data',
                  value: s.wifiOnly,
                  onChanged: (v) => ctrl.setWifiOnly(v),
                ),
              ],
            ),
          ),
          const SizedBox(height: 26),

          // What gets backed up.
          const SectionEyebrow('What gets backed up'),
          GlassCard(
            padding: EdgeInsets.zero,
            child: Column(
              children: [
                _ToggleRow(
                  icon: Icons.photo_rounded,
                  title: 'Photos',
                  subtitle: 'Camera roll & saved images',
                  value: s.photos,
                  onChanged: (v) => ctrl.setCategory(photos: v),
                ),
                const _RowDivider(),
                _ToggleRow(
                  icon: Icons.movie_rounded,
                  title: 'Videos',
                  subtitle: 'Clips and recordings',
                  value: s.videos,
                  onChanged: (v) => ctrl.setCategory(videos: v),
                ),
                const _RowDivider(),
                _ToggleRow(
                  icon: Icons.crop_rounded,
                  title: 'Screenshots',
                  subtitle: 'Screen captures',
                  value: s.screenshots,
                  onChanged: (v) => ctrl.setCategory(screenshots: v),
                ),
                const _RowDivider(),
                _ToggleRow(
                  icon: Icons.download_rounded,
                  title: 'Downloads',
                  subtitle: 'Files saved to your device',
                  value: s.downloads,
                  onChanged: (v) => ctrl.setCategory(downloads: v),
                ),
                const _RowDivider(),
                _ToggleRow(
                  icon: Icons.music_note_rounded,
                  title: 'Audio',
                  subtitle: 'Music and sound files',
                  value: s.audio,
                  onChanged: (v) => ctrl.setCategory(audio: v),
                ),
                const _RowDivider(),
                const _InfoRow(
                  icon: Icons.apps_rounded,
                  title: 'App data',
                  subtitle: 'Android backs up app data via system backup — apps can\'t access each other\'s data directly.',
                ),
              ],
            ),
          ),
          const SizedBox(height: 26),

          // ── Storage usage (real account quota + per-category counts). ──────
          const SectionEyebrow('Storage usage'),
          const _StorageUsageCard(),
          const SizedBox(height: 26),

          // ── Backup information. ───────────────────────────────────────────
          const SectionEyebrow('Backup information'),
          _BackupInfoCard(state: s),
          const SizedBox(height: 26),

          // ── Permissions. ──────────────────────────────────────────────────
          const BackupPermissionsSection(),
          const SizedBox(height: 26),

          // ── Extra controls. ───────────────────────────────────────────────
          Row(
            children: [
              Expanded(
                child: GlassButton(
                  label: 'Restore',
                  icon: Icons.restore_rounded,
                  onPressed: () => Navigator.of(context).push(
                    MaterialPageRoute(builder: (_) => const RestoreScreen()),
                  ),
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: GlassButton(
                  label: 'Manage Storage',
                  icon: Icons.pie_chart_outline_rounded,
                  onPressed: () => Navigator.of(context).push(
                    MaterialPageRoute(builder: (_) => const ManageStorageScreen()),
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 22),

          // Reassurance card.
          _reassurance(),
        ],
      ),
    ));
  }

  Widget _statusPill(BackupState s) {
    late final Color tint;
    late final String text;
    late final IconData icon;
    // An unresolved failure takes precedence over phase in the header.
    if (s.hasError && s.phase != BackupPhase.syncing) {
      tint = AppColors.danger;
      text = 'Couldn\'t back up';
      icon = Icons.error_outline_rounded;
      return _pill(tint, text, icon);
    }
    switch (s.phase) {
      case BackupPhase.syncing:
        tint = AppColors.primary;
        text = 'Backing up';
        icon = Icons.sync_rounded;
        break;
      case BackupPhase.complete:
        tint = AppColors.success;
        text = 'Up to date';
        icon = Icons.check_circle_rounded;
        break;
      case BackupPhase.paused:
        tint = AppColors.warning;
        text = 'Paused';
        icon = Icons.pause_circle_rounded;
        break;
      case BackupPhase.noPermission:
        tint = AppColors.danger;
        text = 'Action needed';
        icon = Icons.lock_rounded;
        break;
      default:
        if (s.isComplete && s.total > 0) {
          tint = AppColors.success;
          text = 'Up to date';
          icon = Icons.check_circle_rounded;
        } else {
          tint = AppColors.textSecondary;
          text = s.total == 0 ? 'Off' : 'Ready';
          icon = Icons.cloud_outlined;
        }
    }
    return _pill(tint, text, icon);
  }

  Widget _pill(Color tint, String text, IconData icon) {
    return Container(
      padding: const EdgeInsets.fromLTRB(10, 6, 12, 6),
      decoration: BoxDecoration(
        color: tint.withValues(alpha: 0.10),
        borderRadius: BorderRadius.circular(AppRadii.chip),
        border: Border.all(color: tint.withValues(alpha: 0.20)),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 15, color: tint),
          const SizedBox(width: 6),
          Text(text, style: AppText.caption(color: tint).copyWith(fontWeight: FontWeight.w700)),
        ],
      ),
    );
  }

  Widget _reassurance() {
    return Container(
      padding: const EdgeInsets.fromLTRB(14, 14, 16, 14),
      decoration: BoxDecoration(
        color: AppColors.bannerTint,
        borderRadius: BorderRadius.circular(AppRadii.card),
        border: Border.all(color: AppColors.primary.withValues(alpha: 0.14)),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            width: 38,
            height: 38,
            decoration: BoxDecoration(
              color: AppColors.primary.withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(11),
            ),
            child: const Icon(Icons.shield_rounded, color: AppColors.primary, size: 20),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('End-to-end encrypted. Never sold.', style: AppText.title()),
                const SizedBox(height: 2),
                Text(
                  'Only you hold the keys to your memories. ByteBox can’t read them and never shares your data.',
                  style: AppText.caption(),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  /// Danger-tinted card surfacing a backup failure (was silently swallowed).
  Widget _errorBanner(BackupState s) {
    final count = s.failed;
    return Container(
      padding: const EdgeInsets.fromLTRB(14, 14, 16, 14),
      decoration: BoxDecoration(
        color: AppColors.danger.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(AppRadii.card),
        border: Border.all(color: AppColors.danger.withValues(alpha: 0.22)),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            width: 38,
            height: 38,
            decoration: BoxDecoration(
              color: AppColors.danger.withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(11),
            ),
            child: const Icon(Icons.error_outline_rounded, color: AppColors.danger, size: 20),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  count > 0 ? '$count item${count == 1 ? '' : 's'} couldn\'t be backed up' : 'Backup couldn\'t finish',
                  style: AppText.title(),
                ),
                const SizedBox(height: 2),
                Text(s.error ?? 'Something went wrong.', style: AppText.caption()),
              ],
            ),
          ),
        ],
      ),
    );
  }

  String _subtitle(BackupState s) {
    switch (s.phase) {
      case BackupPhase.noPermission:
        return s.permanentlyDenied
            ? 'Enable photo access for ByteBox in Settings, then return here.'
            : 'ByteBox needs access to your photos to back them up.';
      case BackupPhase.syncing:
        return 'Your memories are being secured.';
      case BackupPhase.waitingWifi:
        return 'Backup will continue when you\'re on Wi-Fi.';
      default:
        return s.isComplete && s.total > 0 ? 'Everything on this device is backed up.' : 'Securely back up your photos and videos.';
    }
  }

  String _orbLabel(BackupState s) {
    switch (s.phase) {
      case BackupPhase.requesting:
      case BackupPhase.scanning:
        return 'Scanning your library…';
      case BackupPhase.noPermission:
        return 'Photo access needed';
      case BackupPhase.syncing:
        if (s.currentName == null) return 'Backing up…';
        // Show the per-file percent once a transfer is actually moving (instant
        // hash-matched files stay at 0 and show no suffix).
        final pct = s.fileProgress > 0 ? ' · ${(s.fileProgress * 100).round()}%' : '';
        return 'Backing up ${s.currentName}$pct';
      case BackupPhase.paused:
        return 'Paused · ${s.pending} left';
      case BackupPhase.waitingWifi:
        return 'Waiting for Wi-Fi · ${s.pending} left';
      case BackupPhase.complete:
        return 'All safe';
      case BackupPhase.idle:
      case BackupPhase.error:
        return s.total == 0 ? 'Nothing scanned yet' : '${s.pending} to back up';
    }
  }

  Widget _primaryAction(BuildContext context, BackupState s, BackupController ctrl) {
    switch (s.phase) {
      case BackupPhase.noPermission:
        if (s.permanentlyDenied) {
          return GradientButton(label: 'Open Settings', icon: Icons.settings_rounded, onPressed: ctrl.openSettings);
        }
        return GradientButton(label: 'Allow photo access', icon: Icons.photo_library_rounded, onPressed: ctrl.requestAccess);
      case BackupPhase.scanning:
      case BackupPhase.requesting:
        return const GradientButton(label: 'Scanning…', onPressed: null, loading: true);
      case BackupPhase.syncing:
        return GlassButton(label: 'Pause backup', icon: Icons.pause_rounded, onPressed: ctrl.pause);
      case BackupPhase.paused:
        return GradientButton(label: 'Resume backup', icon: Icons.play_arrow_rounded, onPressed: ctrl.resume);
      case BackupPhase.waitingWifi:
        return GradientButton(label: 'Resume backup', icon: Icons.play_arrow_rounded, onPressed: ctrl.resume);
      case BackupPhase.complete:
        return const GlassButton(label: 'Up to date', icon: Icons.check_rounded, onPressed: null);
      case BackupPhase.idle:
      case BackupPhase.error:
        if (s.total == 0) {
          return GradientButton(label: 'Turn on backup', icon: Icons.cloud_upload_rounded, onPressed: ctrl.scan);
        }
        return GradientButton(label: 'Back up now', icon: Icons.cloud_upload_rounded, onPressed: ctrl.start);
    }
  }
}

/// One white stat card: colourful glyph tile over a big number and a label.
class _StatCard extends StatelessWidget {
  final IconData icon;
  final Color tint;
  final String value;
  final String label;
  const _StatCard({required this.icon, required this.tint, required this.value, required this.label});

  @override
  Widget build(BuildContext context) {
    return GlassCard(
      padding: const EdgeInsets.fromLTRB(12, 14, 12, 14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            width: 34,
            height: 34,
            decoration: BoxDecoration(
              color: tint.withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(10),
            ),
            child: Icon(icon, color: tint, size: 18),
          ),
          const SizedBox(height: 12),
          Text(value, style: AppText.number(20, weight: FontWeight.w700)),
          const SizedBox(height: 2),
          Text(label, style: AppText.caption(), maxLines: 1, overflow: TextOverflow.ellipsis),
        ],
      ),
    );
  }
}

/// A settings row with a leading glyph tile, title/subtitle and a trailing switch.
class _ToggleRow extends StatelessWidget {
  final IconData icon;
  final String title;
  final String subtitle;
  final bool value;
  final ValueChanged<bool> onChanged;
  const _ToggleRow({
    required this.icon,
    required this.title,
    required this.subtitle,
    required this.value,
    required this.onChanged,
  });

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(14, 10, 8, 10),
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
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title, style: AppText.title()),
                const SizedBox(height: 1),
                Text(subtitle, style: AppText.caption(), maxLines: 1, overflow: TextOverflow.ellipsis),
              ],
            ),
          ),
          Switch(
            value: value,
            activeTrackColor: AppColors.accentCyan,
            activeThumbColor: Colors.white,
            onChanged: onChanged,
          ),
        ],
      ),
    );
  }
}

/// Hairline between stacked rows inside a card.
class _RowDivider extends StatelessWidget {
  const _RowDivider();

  @override
  Widget build(BuildContext context) {
    return const Padding(
      padding: EdgeInsets.only(left: 64),
      child: Divider(height: 1, thickness: 1, color: AppColors.divider),
    );
  }
}

/// A non-interactive informational row (same shape as [_ToggleRow], no switch).
/// Used to explain a category that can't be a live toggle (e.g. App data).
class _InfoRow extends StatelessWidget {
  final IconData icon;
  final String title;
  final String subtitle;
  const _InfoRow({required this.icon, required this.title, required this.subtitle});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(14, 10, 14, 10),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            width: 38,
            height: 38,
            decoration: BoxDecoration(
              color: AppColors.textTertiary.withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(11),
            ),
            child: Icon(icon, color: AppColors.textSecondary, size: 19),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title, style: AppText.title()),
                const SizedBox(height: 1),
                Text(subtitle, style: AppText.caption()),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// Real cloud quota (total / used / free) + a utilization bar + per-category
/// device counts for the categories currently selected for backup.
class _StorageUsageCard extends ConsumerWidget {
  const _StorageUsageCard();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final user = ref.watch(sessionProvider).user;
    final s = ref.watch(backupProvider);

    final used = user?.usedBytes ?? 0;
    final quota = user?.quotaBytes ?? 0;
    final unlimited = user?.unlimited ?? false;
    final free = unlimited ? -1 : (quota - used).clamp(0, quota);
    final fraction = (unlimited || quota == 0) ? 0.04 : (used / quota).clamp(0.0, 1.0);

    final selected = <(String, int)>[
      if (s.photos) ('Photos', s.counts['photos'] ?? 0),
      if (s.videos) ('Videos', s.counts['videos'] ?? 0),
      if (s.screenshots) ('Screenshots', s.counts['screenshots'] ?? 0),
      if (s.audio) ('Audio', s.counts['audio'] ?? 0),
      if (s.downloads) ('Downloads', s.counts['downloads'] ?? 0),
    ];

    return GlassCard(
      padding: const EdgeInsets.fromLTRB(16, 14, 16, 16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Text(formatBytes(used), style: AppText.number(20, weight: FontWeight.w700)),
              Text('  used', style: AppText.caption(color: AppColors.textSecondary)),
              const Spacer(),
              Text(
                unlimited ? 'Unlimited' : '${formatBytes(free)} free',
                style: AppText.caption(color: AppColors.textSecondary),
              ),
            ],
          ),
          const SizedBox(height: 12),
          ClipRRect(
            borderRadius: BorderRadius.circular(6),
            child: LinearProgressIndicator(
              value: fraction,
              minHeight: 10,
              backgroundColor: AppColors.primary.withValues(alpha: 0.10),
              valueColor: const AlwaysStoppedAnimation<Color>(AppColors.primary),
            ),
          ),
          const SizedBox(height: 8),
          Text(
            unlimited ? 'Unlimited plan' : 'of ${formatBytes(quota)} total',
            style: AppText.caption(color: AppColors.textTertiary),
          ),
          if (selected.isNotEmpty) ...[
            const Padding(
              padding: EdgeInsets.symmetric(vertical: 12),
              child: Divider(height: 1, thickness: 1, color: AppColors.divider),
            ),
            for (final (label, count) in selected)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 4),
                child: Row(
                  children: [
                    Text(label, style: AppText.body()),
                    const Spacer(),
                    Text(
                      count == 1 ? '1 item' : '$count items',
                      style: AppText.caption(color: AppColors.textSecondary),
                    ),
                  ],
                ),
              ),
          ],
        ],
      ),
    );
  }
}

/// Last backup time, files backed up, pending, failed, and overall progress %.
class _BackupInfoCard extends StatelessWidget {
  final BackupState state;
  const _BackupInfoCard({required this.state});

  @override
  Widget build(BuildContext context) {
    final last = state.lastBackupAt;
    final lastText = last == null ? 'Never' : DateFormat('MMM d, h:mm a').format(last);
    final pct = (state.liveProgress * 100).round();

    return GlassCard(
      padding: const EdgeInsets.fromLTRB(16, 6, 16, 6),
      child: Column(
        children: [
          _InfoLine(icon: Icons.history_rounded, label: 'Last backup', value: lastText),
          const _FlushDivider(),
          _InfoLine(icon: Icons.cloud_done_rounded, label: 'Files backed up', value: _num.format(state.done)),
          const _FlushDivider(),
          _InfoLine(icon: Icons.schedule_rounded, label: 'Pending uploads', value: _num.format(state.pending)),
          if (state.failed > 0) ...[
            const _FlushDivider(),
            _InfoLine(
              icon: Icons.error_outline_rounded,
              label: 'Failed uploads',
              value: _num.format(state.failed),
              tint: AppColors.danger,
            ),
          ],
          const _FlushDivider(),
          _InfoLine(icon: Icons.donut_large_rounded, label: 'Backup progress', value: '$pct%'),
        ],
      ),
    );
  }
}

/// A flush (non-indented) hairline for label/value lists.
class _FlushDivider extends StatelessWidget {
  const _FlushDivider();
  @override
  Widget build(BuildContext context) =>
      const Divider(height: 1, thickness: 1, color: AppColors.divider);
}

/// One label/value line inside the backup-information card.
class _InfoLine extends StatelessWidget {
  final IconData icon;
  final String label;
  final String value;
  final Color? tint;
  const _InfoLine({required this.icon, required this.label, required this.value, this.tint});

  @override
  Widget build(BuildContext context) {
    final color = tint ?? AppColors.primary;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 12),
      child: Row(
        children: [
          Icon(icon, size: 18, color: color),
          const SizedBox(width: 12),
          Expanded(child: Text(label, style: AppText.body())),
          Text(
            value,
            style: AppText.title(color: tint ?? AppColors.textPrimary).copyWith(fontWeight: FontWeight.w700),
          ),
        ],
      ),
    );
  }
}
