import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:permission_handler/permission_handler.dart';

import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/glass.dart';
import '../account/upload_preferences_screen.dart';
import 'backup_controller.dart';

/// A permissions hub for backup. Each row explains *why* a permission is needed
/// and lets the user grant it explicitly — ByteBox only reads data after the
/// matching permission is granted. Statuses refresh when returning from system
/// Settings. Mirrors the card style used elsewhere on the Backup screen.
class BackupPermissionsSection extends ConsumerStatefulWidget {
  const BackupPermissionsSection({super.key});

  @override
  ConsumerState<BackupPermissionsSection> createState() => _BackupPermissionsSectionState();
}

class _BackupPermissionsSectionState extends ConsumerState<BackupPermissionsSection>
    with WidgetsBindingObserver {
  bool _notifGranted = false;
  bool _bgGranted = false;
  bool _loaded = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _refresh();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _refresh();
  }

  Future<void> _refresh() async {
    try {
      final notif = await Permission.notification.status;
      // Battery-optimization exemption is Android-only; treat as granted
      // elsewhere so the row reads "On" rather than a dead control.
      final bg = Platform.isAndroid ? await Permission.ignoreBatteryOptimizations.status : PermissionStatus.granted;
      if (!mounted) return;
      setState(() {
        _notifGranted = notif.isGranted;
        _bgGranted = bg.isGranted;
        _loaded = true;
      });
    } catch (_) {
      if (mounted) setState(() => _loaded = true);
    }
  }

  Future<void> _grant(Permission permission) async {
    final status = await permission.request();
    if (status.isPermanentlyDenied) {
      await openAppSettings();
    }
    await _refresh();
  }

  @override
  Widget build(BuildContext context) {
    final s = ref.watch(backupProvider);
    final ctrl = ref.read(backupProvider.notifier);
    final photosGranted = s.phase != BackupPhase.noPermission && !s.permanentlyDenied;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const SectionEyebrow('Permissions'),
        GlassCard(
          padding: EdgeInsets.zero,
          child: Column(
            children: [
              _PermissionRow(
                icon: Icons.photo_library_rounded,
                title: 'Photos & media',
                why: 'So ByteBox can read the photos and videos you choose to back up.',
                granted: photosGranted,
                onGrant: () => s.permanentlyDenied ? ctrl.openSettings() : ctrl.requestAccess(),
              ),
              const _Hairline(),
              _PermissionRow(
                icon: Icons.notifications_active_rounded,
                title: 'Notifications',
                why: 'To tell you when a backup finishes, pauses, or needs attention.',
                granted: _notifGranted,
                loading: !_loaded,
                onGrant: () => _grant(Permission.notification),
              ),
              const _Hairline(),
              _PermissionRow(
                icon: Icons.battery_charging_full_rounded,
                title: 'Background activity',
                why: 'Lets a running backup keep going when the app isn\'t in the foreground, instead of being stopped by battery saver.',
                granted: _bgGranted,
                loading: !_loaded,
                onGrant: Platform.isAndroid ? () => _grant(Permission.ignoreBatteryOptimizations) : null,
              ),
              const _Hairline(),
              _PermissionRow(
                icon: Icons.wifi_rounded,
                title: 'Network access',
                why: s.wifiOnly
                    ? 'Backups upload over Wi-Fi only. Tap to change upload network.'
                    : 'Backups can upload over Wi-Fi or mobile data. Tap to change.',
                granted: true,
                actionLabel: 'Change',
                onGrant: () => Navigator.of(context).push(
                  MaterialPageRoute(builder: (_) => const UploadPreferencesScreen()),
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }
}

class _PermissionRow extends StatelessWidget {
  final IconData icon;
  final String title;
  final String why;
  final bool granted;
  final bool loading;
  final String? actionLabel;
  final VoidCallback? onGrant;
  const _PermissionRow({
    required this.icon,
    required this.title,
    required this.why,
    required this.granted,
    this.loading = false,
    this.actionLabel,
    this.onGrant,
  });

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(14, 12, 12, 12),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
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
                const SizedBox(height: 2),
                Text(why, style: AppText.caption()),
              ],
            ),
          ),
          const SizedBox(width: 10),
          _trailing(),
        ],
      ),
    );
  }

  Widget _trailing() {
    if (loading) {
      return const SizedBox(
        width: 18,
        height: 18,
        child: CircularProgressIndicator(strokeWidth: 2, color: AppColors.textTertiary),
      );
    }
    if (granted && actionLabel == null) {
      return Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          const Icon(Icons.check_circle_rounded, size: 16, color: AppColors.success),
          const SizedBox(width: 4),
          Text('On', style: AppText.caption(color: AppColors.success).copyWith(fontWeight: FontWeight.w700)),
        ],
      );
    }
    return TextButton(
      onPressed: onGrant,
      style: TextButton.styleFrom(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
        minimumSize: Size.zero,
        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
      ),
      child: Text(
        actionLabel ?? 'Allow',
        style: AppText.body(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700),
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
