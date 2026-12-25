import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:permission_handler/permission_handler.dart';

import '../../core/api_client.dart';
import '../../services/push_service.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/glass.dart';

/// Settings → Notification Settings. Controls the recurring "what's new in
/// Channels" push.
///
/// This toggle is not optional polish: re-engagement push has to be switchable
/// off from inside the app under Apple review guideline 4.5.4, and Play expects
/// the same. Turning it off stops the server-side schedule for this user; chat
/// and channel-post notifications are unaffected.
class NotificationSettingsScreen extends ConsumerStatefulWidget {
  const NotificationSettingsScreen({super.key});

  @override
  ConsumerState<NotificationSettingsScreen> createState() => _NotificationSettingsScreenState();
}

class _NotificationSettingsScreenState extends ConsumerState<NotificationSettingsScreen>
    with WidgetsBindingObserver {
  bool? _channelUpdates;
  String? _error;
  // OS-level permission. Every toggle on this screen is downstream of it: with
  // it off the server still sends and the device silently drops, which is
  // indistinguishable from "notifications are broken" — so say so here.
  //
  // Android only. hasPushPermission() hard-returns false on iOS (Firebase is
  // never initialised there), so treating it as a permission signal on iOS
  // would pin the warning card on permanently — with Android copy — on the very
  // screen Apple review 4.5.4 sends a tester to.
  bool _osAllowed = true;

  @override
  void initState() {
    super.initState();
    // Resume is the hook that matters: the user leaves for the system settings
    // page and comes back. openAppSettings() returns as soon as that page is
    // launched, not when they return, so awaiting it proves nothing. Same
    // pattern as BackupPermissionsSection.
    WidgetsBinding.instance.addObserver(this);
    _load();
    _refreshOsPermission();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _refreshOsPermission();
  }

  Future<void> _refreshOsPermission() async {
    if (!Platform.isAndroid) return;
    final allowed = await hasPushPermission();
    if (mounted && allowed != _osAllowed) setState(() => _osAllowed = allowed);
  }

  Future<void> _load() async {
    try {
      final v = await ref.read(apiClientProvider).getChannelUpdatesEnabled();
      if (mounted) setState(() => _channelUpdates = v);
    } catch (_) {
      if (mounted) setState(() => _error = 'Could not load notification settings');
    }
  }

  Future<void> _save(bool v) async {
    final previous = _channelUpdates;
    setState(() => _channelUpdates = v); // optimistic
    try {
      final saved = await ref.read(apiClientProvider).setChannelUpdatesEnabled(v);
      if (mounted) setState(() => _channelUpdates = saved);
    } catch (_) {
      if (!mounted) return;
      setState(() => _channelUpdates = previous);
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not save')));
    }
  }

  @override
  Widget build(BuildContext context) {
    final v = _channelUpdates;
    return AuroraScaffold(
      appBar: AppBar(title: Text('Notification Settings', style: AppText.title())),
      body: _error != null
          ? Center(child: Text(_error!, style: AppText.body(color: AppColors.textSecondary)))
          : v == null
              ? Center(child: CircularProgressIndicator(color: AppColors.primary))
              : ListView(
                  padding: const EdgeInsets.fromLTRB(16, 12, 16, 40),
                  children: [
                    if (!_osAllowed) ...[
                      // No refresh after the await: openAppSettings() resolves
                      // on launch, not on return. didChangeAppLifecycleState
                      // clears the card when the user actually comes back.
                      _PermissionWarning(onOpen: openAppSettings),
                      const SizedBox(height: 18),
                    ],
                    const SectionEyebrow('Channels'),
                    const SizedBox(height: 10),
                    _SwitchRow(
                      icon: Icons.play_circle_outline_rounded,
                      title: 'What\'s new in Channels',
                      subtitle: 'Occasional reminders to check your channels for new videos.',
                      value: v,
                      onChanged: _save,
                    ),
                    const SizedBox(height: 14),
                    Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 4),
                      child: Text(
                        'Turning this off stops the reminders only. You will still get '
                        'notifications for messages and for posts in channels you follow.',
                        style: AppText.caption(color: AppColors.textSecondary),
                      ),
                    ),
                  ],
                ),
    );
  }
}

/// Shown when Android notifications are off for the app.
///
/// Without this the screen is a lie: both switches read "on" while nothing can
/// ever arrive. The permission cannot be re-requested once Android has taken a
/// decision, so the only honest action is a route to the system settings page.
class _PermissionWarning extends StatelessWidget {
  final Future<void> Function() onOpen;
  const _PermissionWarning({required this.onOpen});

  @override
  Widget build(BuildContext context) {
    return SolidCard(
      padding: const EdgeInsets.fromLTRB(14, 14, 14, 10),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(Icons.notifications_off_rounded, size: 20, color: AppColors.danger),
              const SizedBox(width: 12),
              Expanded(
                child: Text('Notifications are turned off',
                    style: AppText.body().copyWith(fontWeight: FontWeight.w700)),
              ),
            ],
          ),
          const SizedBox(height: 6),
          Text(
            'Android is blocking notifications for ByteBox, so nothing below can '
            'reach you. Turn them on in system settings.',
            style: AppText.caption(color: AppColors.textSecondary),
          ),
          const SizedBox(height: 4),
          Align(
            alignment: Alignment.centerLeft,
            child: TextButton(
              onPressed: onOpen,
              child: Text('Open settings',
                  style: AppText.body(color: AppColors.primary)
                      .copyWith(fontWeight: FontWeight.w700)),
            ),
          ),
        ],
      ),
    );
  }
}

class _SwitchRow extends StatelessWidget {
  final IconData icon;
  final String title;
  final String subtitle;
  final bool value;
  final ValueChanged<bool> onChanged;
  const _SwitchRow({
    required this.icon,
    required this.title,
    required this.subtitle,
    required this.value,
    required this.onChanged,
  });

  @override
  Widget build(BuildContext context) {
    return SolidCard(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
      child: Row(
        children: [
          Icon(icon, size: 20, color: AppColors.primary),
          const SizedBox(width: 14),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title, style: AppText.body()),
                const SizedBox(height: 2),
                Text(subtitle, style: AppText.caption(color: AppColors.textSecondary)),
              ],
            ),
          ),
          Switch(value: value, activeThumbColor: AppColors.primary, onChanged: onChanged),
        ],
      ),
    );
  }
}
