import 'dart:async';
import 'dart:io';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../core/session.dart';
import '../../theme/theme_controller.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/glass.dart';
import '../backup/backup_screen.dart';
import '../billing/pricing_screen.dart';
import '../files/file_ops_ui.dart';
import '../files/files_providers.dart';
import '../notifications/notifications_screen.dart';
import '../referral/referral_screen.dart';
import '../shared/shared_screen.dart';
import '../trash/trash_screen.dart';
import '../chat/qr_connect.dart';
import '../upload/upload_manager_screen.dart';
import 'privacy_screen.dart';
import 'change_password_screen.dart';
import 'sessions_screen.dart';
import 'upload_preferences_screen.dart';

/// The 'Me' tab — a dense, TeraBox-familiar profile hub. Identity card (avatar
/// upload + name edit), upgrade banner, storage card, a functional feature grid,
/// grouped settings, and sign out.
class AccountScreen extends ConsumerWidget {
  const AccountScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final user = ref.watch(sessionProvider).user;
    final unread = ref.watch(unreadCountProvider).asData?.value ?? 0;

    if (user == null) {
      return SafeArea(
        bottom: false,
        child: Center(child: CircularProgressIndicator(color: AppColors.primary)),
      );
    }

    void push(Widget screen) => Navigator.of(context).push(MaterialPageRoute(builder: (_) => screen));

    Future<void> pickAvatar() async {
      final messenger = ScaffoldMessenger.of(context);
      final picked = await ImagePicker().pickImage(source: ImageSource.gallery, maxWidth: 1024, imageQuality: 85);
      if (picked == null) return;
      try {
        await ref.read(apiClientProvider).uploadAvatar(File(picked.path));
        await ref.read(sessionProvider.notifier).refreshUser();
        messenger.showSnackBar(const SnackBar(content: Text('Profile photo updated')));
      } catch (_) {
        messenger.showSnackBar(const SnackBar(content: Text('Could not update photo')));
      }
    }

    Future<void> editName() async {
      final messenger = ScaffoldMessenger.of(context);
      final name = await promptRename(context, title: 'Your name', initial: user.displayName);
      if (name == null || name == user.displayName) return;
      try {
        await ref.read(apiClientProvider).updateProfile(displayName: name);
        await ref.read(sessionProvider.notifier).refreshUser();
        messenger.showSnackBar(const SnackBar(content: Text('Name updated')));
      } catch (_) {
        messenger.showSnackBar(const SnackBar(content: Text('Could not update name')));
      }
    }

    Future<void> editUsername() async {
      final messenger = ScaffoldMessenger.of(context);
      // Dialog checks availability live and only lets you Save a free handle.
      final uname = await showDialog<String>(
        context: context,
        builder: (_) => _UsernameDialog(current: user.username ?? ''),
      );
      if (uname == null || uname == (user.username ?? '')) return;
      try {
        await ref.read(apiClientProvider).updateProfile(username: uname);
        await ref.read(sessionProvider.notifier).refreshUser();
        messenger.showSnackBar(const SnackBar(content: Text('Username updated')));
      } on DioException catch (e) {
        // Availability was checked live; a 409 here is only a rare race.
        final msg = e.response?.statusCode == 409
            ? 'That username was just taken'
            : e.response?.statusCode == 400
                ? 'Use 3–20 lowercase letters, numbers or _'
                : 'Could not update username';
        messenger.showSnackBar(SnackBar(content: Text(msg)));
      }
    }

    var i = 0;
    Widget enter(Widget child) {
      final delay = Duration(milliseconds: 50 * i++);
      return child.animate().fadeIn(duration: AppDur.entrance, delay: delay).slideY(begin: 0.06, curve: Curves.easeOutCubic);
    }

    return SafeArea(
      bottom: false,
      child: ListView(
        padding: const EdgeInsets.fromLTRB(20, 16, 20, 120),
        children: [
          Text('Me', style: AppText.h1()),
          const SizedBox(height: 16),

          enter(_ProfileHeader(user: user, onAvatar: pickAvatar, onEditName: editName)),
          const SizedBox(height: 14),

          if (!user.isPremium) ...[
            enter(_PremiumBanner(onTap: () => push(const PricingScreen(source: 'account_banner')))),
            const SizedBox(height: 14),
          ],

          enter(_StorageCard(user: user)),
          const SizedBox(height: 24),

          const SectionEyebrow('Quick access'),
          enter(_FeatureGrid(
            unread: unread,
            onBackup: () => push(const BackupScreen()),
            onTrash: () => push(const TrashScreen()),
            onNotifications: () => push(const NotificationsScreen()),
            onReferral: () => push(const ReferralScreen()),
            onDevices: () => push(const SessionsScreen()),
            onPassword: () => push(const ChangePasswordScreen()),
            onUpgrade: () => push(const PricingScreen(source: 'account_upgrade')),
            onHelp: () => _openUrl(context, 'mailto:help@byteboxapp.com'),
          )),
          const SizedBox(height: 24),

          const SectionEyebrow('Settings'),
          enter(_SettingsGroup(
            rows: [
              const _DarkModeRow(),
              _SettingRow(icon: Icons.alternate_email_rounded, title: user.username != null ? '@${user.username}' : 'Set a username', onTap: editUsername),
              _SettingRow(icon: Icons.qr_code_rounded, title: 'My QR code', onTap: () => push(const ProfileQrScreen())),
              _SettingRow(icon: Icons.notifications_none_rounded, title: 'Notifications', badge: unread, onTap: () => push(const NotificationsScreen())),
              _SettingRow(icon: Icons.link_rounded, title: 'Shared links', onTap: () => push(const SharedScreen())),
              _SettingRow(icon: Icons.swap_vert_rounded, title: 'Upload Manager', onTap: () => push(const UploadManagerScreen())),
              _SettingRow(icon: Icons.cloud_upload_outlined, title: 'Upload Preferences', onTap: () => push(const UploadPreferencesScreen())),
              _SettingRow(icon: Icons.shield_outlined, title: 'Privacy', onTap: () => push(const PrivacyScreen())),
              _SettingRow(icon: Icons.lock_outline_rounded, title: 'Change Password', onTap: () => push(const ChangePasswordScreen())),
              _SettingRow(icon: Icons.devices_rounded, title: 'Manage Devices', onTap: () => push(const SessionsScreen())),
              _SettingRow(icon: Icons.policy_outlined, title: 'Privacy Policy', onTap: () => _openUrl(context, 'https://byteboxapp.com/privacy')),
              _SettingRow(icon: Icons.description_outlined, title: 'Terms of Service', onTap: () => _openUrl(context, 'https://byteboxapp.com/terms')),
              _SettingRow(icon: Icons.info_outline_rounded, title: 'About', onTap: () => _showAbout(context)),
            ],
          )),
          const SizedBox(height: 18),

          enter(SolidCard(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 15),
            onTap: () => ref.read(sessionProvider.notifier).signOut(),
            child: Row(
              children: [
                Icon(Icons.logout_rounded, color: AppColors.danger, size: 22),
                const SizedBox(width: 14),
                Text('Sign out', style: AppText.body(color: AppColors.danger).copyWith(fontWeight: FontWeight.w700)),
              ],
            ),
          )),
        ],
      ),
    );
  }
}

/// Opens a URL (web page or mailto:) in the appropriate external app, with a
/// graceful fallback if nothing can handle it.
Future<void> _openUrl(BuildContext context, String url) async {
  try {
    final ok = await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
    if (!ok && context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not open link')));
    }
  } catch (_) {
    if (context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not open link')));
    }
  }
}

/// Username editor with a live "available / taken" check (debounced), Telegram-
/// style. Only a valid, available handle (different from the current one) can be
/// saved; returns the chosen username via Navigator.pop.
class _UsernameDialog extends ConsumerStatefulWidget {
  final String current;
  const _UsernameDialog({required this.current});

  @override
  ConsumerState<_UsernameDialog> createState() => _UsernameDialogState();
}

class _UsernameDialogState extends ConsumerState<_UsernameDialog> {
  static final RegExp _re = RegExp(r'^[a-z0-9_]{3,20}$');
  late final TextEditingController _ctl = TextEditingController(text: widget.current);
  Timer? _debounce;
  String? _status;
  bool _available = false;
  bool _checking = false;
  int _seq = 0;

  @override
  void initState() {
    super.initState();
    _ctl.addListener(_onChanged);
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _ctl.dispose();
    super.dispose();
  }

  void _onChanged() {
    final v = _ctl.text.trim().toLowerCase();
    _debounce?.cancel();
    if (v == widget.current) {
      setState(() {
        _status = null;
        _available = false;
        _checking = false;
      });
      return;
    }
    if (!_re.hasMatch(v)) {
      setState(() {
        _status = '3–20 chars: a–z, 0–9, underscore';
        _available = false;
        _checking = false;
      });
      return;
    }
    setState(() {
      _checking = true;
      _available = false;
      _status = 'Checking…';
    });
    final my = ++_seq;
    _debounce = Timer(const Duration(milliseconds: 400), () async {
      try {
        final r = await ref.read(apiClientProvider).checkUsername(v);
        if (!mounted || my != _seq) return;
        setState(() {
          _checking = false;
          _available = r.available;
          _status = r.available ? 'Username available' : (r.reason ?? 'Username already taken');
        });
      } catch (_) {
        if (!mounted || my != _seq) return;
        setState(() {
          _checking = false;
          _available = false;
          _status = 'Could not check availability';
        });
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final v = _ctl.text.trim().toLowerCase();
    final canSave = _available && !_checking && v != widget.current;
    final statusColor = _available ? AppColors.success : (_checking ? AppColors.textSecondary : AppColors.danger);
    return AlertDialog(
      backgroundColor: AppColors.surface,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.card)),
      title: Text('Username', style: AppText.title()),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          TextField(
            controller: _ctl,
            autofocus: true,
            autocorrect: false,
            enableSuggestions: false,
            inputFormatters: [FilteringTextInputFormatter.allow(RegExp(r'[a-zA-Z0-9_]'))],
            decoration: const InputDecoration(prefixText: '@', hintText: 'username'),
          ),
          const SizedBox(height: 10),
          if (_status != null)
            Row(
              children: [
                Icon(
                  _available ? Icons.check_circle_rounded : (_checking ? Icons.hourglass_empty_rounded : Icons.error_outline_rounded),
                  size: 15,
                  color: statusColor,
                ),
                const SizedBox(width: 6),
                Expanded(child: Text(_status!, style: AppText.caption(color: statusColor))),
              ],
            ),
        ],
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: Text('Cancel', style: AppText.body(color: AppColors.textSecondary))),
        TextButton(
          onPressed: canSave ? () => Navigator.pop(context, v) : null,
          child: Text('Save', style: AppText.body(color: canSave ? AppColors.primary : AppColors.textTertiary).copyWith(fontWeight: FontWeight.w700)),
        ),
      ],
    );
  }
}

/// In-app About dialog (app name, version, legalese).
void _showAbout(BuildContext context) {
  showAboutDialog(
    context: context,
    applicationName: 'ByteBox',
    applicationVersion: 'Version 1.0.0',
    applicationLegalese: '© 2026 Netsphere Technologies',
    children: const [
      SizedBox(height: 10),
      Text('Private, encrypted cloud storage for your photos, videos, and files.'),
    ],
  );
}

/// Avatar (uploaded photo or initial), name + email, an edit pencil, and a plan chip.
class _ProfileHeader extends StatelessWidget {
  final User user;
  final VoidCallback onAvatar;
  final VoidCallback onEditName;
  const _ProfileHeader({required this.user, required this.onAvatar, required this.onEditName});

  @override
  Widget build(BuildContext context) {
    final name = user.displayName.isNotEmpty ? user.displayName : 'ByteBox User';
    final email = (user.email != null && user.email!.isNotEmpty) ? user.email! : (user.phone ?? '');
    final hasAvatar = user.avatarUrl != null && user.avatarUrl!.isNotEmpty;

    return GlassCard(
      padding: const EdgeInsets.all(18),
      child: Row(
        children: [
          GestureDetector(
            onTap: onAvatar,
            child: Stack(
              children: [
                Container(
                  width: 60,
                  height: 60,
                  alignment: Alignment.center,
                  clipBehavior: Clip.antiAlias,
                  decoration: BoxDecoration(shape: BoxShape.circle, gradient: AppGradients.button),
                  child: hasAvatar
                      ? CachedNetworkImage(
                          imageUrl: user.avatarUrl!,
                          width: 60,
                          height: 60,
                          fit: BoxFit.cover,
                          errorWidget: (_, _, _) => Text(user.initial, style: AppText.number(24, weight: FontWeight.w700, color: AppColors.textOnAccent)),
                        )
                      : Text(user.initial, style: AppText.number(24, weight: FontWeight.w700, color: AppColors.textOnAccent)),
                ),
                Positioned(
                  right: 0,
                  bottom: 0,
                  child: Container(
                    padding: const EdgeInsets.all(3),
                    decoration: BoxDecoration(shape: BoxShape.circle, color: AppColors.surface),
                    child: Icon(Icons.photo_camera_rounded, size: 14, color: AppColors.primary),
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(width: 16),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Flexible(child: Text(name, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.title())),
                    const SizedBox(width: 6),
                    GestureDetector(
                      onTap: onEditName,
                      child: Icon(Icons.edit_outlined, size: 16, color: AppColors.textTertiary),
                    ),
                  ],
                ),
                if (email.isNotEmpty) ...[
                  const SizedBox(height: 3),
                  Text(email, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.caption()),
                ],
                const SizedBox(height: 9),
                _PlanChip(premium: user.isPremium),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _PlanChip extends StatelessWidget {
  final bool premium;
  const _PlanChip({required this.premium});

  @override
  Widget build(BuildContext context) {
    if (premium) {
      return Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
        decoration: BoxDecoration(gradient: AppGradients.button, borderRadius: BorderRadius.circular(AppRadii.chip)),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Icon(Icons.workspace_premium_rounded, size: 13, color: AppColors.textOnAccent),
            const SizedBox(width: 5),
            Text('Premium', style: AppText.caption(color: AppColors.textOnAccent).copyWith(fontWeight: FontWeight.w700)),
          ],
        ),
      );
    }
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
      decoration: BoxDecoration(color: AppColors.bannerTint, borderRadius: BorderRadius.circular(AppRadii.chip)),
      child: Text('Free plan', style: AppText.caption(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700)),
    );
  }
}

class _PremiumBanner extends StatelessWidget {
  final VoidCallback onTap;
  const _PremiumBanner({required this.onTap});

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 18),
        decoration: BoxDecoration(
          gradient: AppGradients.aurora,
          borderRadius: BorderRadius.circular(AppRadii.card),
          boxShadow: [auroraGlow(AppColors.accentIndigo, opacity: 0.22, blur: 22)],
        ),
        child: Row(
          children: [
            Container(
              width: 44,
              height: 44,
              alignment: Alignment.center,
              decoration: BoxDecoration(color: Colors.white.withValues(alpha: 0.18), borderRadius: BorderRadius.circular(12)),
              child: const Icon(Icons.workspace_premium_rounded, color: Colors.white, size: 24),
            ),
            const SizedBox(width: 14),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('Go Premium', style: AppText.title(color: AppColors.textOnAccent).copyWith(fontWeight: FontWeight.w700)),
                  const SizedBox(height: 2),
                  Text('Unlimited Backup', maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.caption(color: Colors.white.withValues(alpha: 0.92))),
                ],
              ),
            ),
            const SizedBox(width: 8),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
              decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(AppRadii.chip)),
              child: Text('Upgrade', style: AppText.caption(color: AppColors.primary).copyWith(fontWeight: FontWeight.w800)),
            ),
          ],
        ),
      ),
    );
  }
}

class _StorageCard extends StatelessWidget {
  final User user;
  const _StorageCard({required this.user});

  @override
  Widget build(BuildContext context) {
    final fraction = user.usedFraction.clamp(0.0, 1.0);
    return GlassCard(
      padding: const EdgeInsets.all(18),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(Icons.cloud_outlined, color: AppColors.primary, size: 18),
              const SizedBox(width: 8),
              Text('Storage', style: AppText.title()),
              const Spacer(),
              Text('${(fraction * 100).round()}%', style: AppText.number(13, weight: FontWeight.w700, color: AppColors.primary)),
            ],
          ),
          const SizedBox(height: 14),
          LayoutBuilder(
            builder: (context, constraints) => Stack(
              children: [
                Container(height: 6, decoration: BoxDecoration(color: AppColors.surfacePressed, borderRadius: BorderRadius.circular(6))),
                Container(height: 6, width: constraints.maxWidth * fraction, decoration: BoxDecoration(color: AppColors.primary, borderRadius: BorderRadius.circular(6))),
              ],
            ),
          ),
          const SizedBox(height: 12),
          Row(
            children: [
              Text(formatBytes(user.usedBytes), style: AppText.number(13, weight: FontWeight.w700)),
              Text(' of ', style: AppText.caption()),
              Text(formatBytes(user.quotaBytes), style: AppText.number(13, weight: FontWeight.w600, color: AppColors.textSecondary)),
              Text(' used', style: AppText.caption()),
            ],
          ),
        ],
      ),
    );
  }
}

class _FeatureGrid extends StatelessWidget {
  final int unread;
  final VoidCallback onBackup;
  final VoidCallback onTrash;
  final VoidCallback onNotifications;
  final VoidCallback onReferral;
  final VoidCallback onDevices;
  final VoidCallback onPassword;
  final VoidCallback onUpgrade;
  final VoidCallback onHelp;
  const _FeatureGrid({
    required this.unread,
    required this.onBackup,
    required this.onTrash,
    required this.onNotifications,
    required this.onReferral,
    required this.onDevices,
    required this.onPassword,
    required this.onUpgrade,
    required this.onHelp,
  });

  @override
  Widget build(BuildContext context) {
    final tiles = <_FeatureTile>[
      _FeatureTile(icon: Icons.cloud_upload_outlined, label: 'Backup', onTap: onBackup),
      _FeatureTile(icon: Icons.delete_outline_rounded, label: 'Recycle Bin', onTap: onTrash),
      _FeatureTile(icon: Icons.notifications_none_rounded, label: 'Alerts', onTap: onNotifications, badge: unread),
      _FeatureTile(icon: Icons.card_giftcard_rounded, label: 'Invite', onTap: onReferral),
      _FeatureTile(icon: Icons.devices_rounded, label: 'Devices', onTap: onDevices),
      _FeatureTile(icon: Icons.lock_outline_rounded, label: 'Password', onTap: onPassword),
      _FeatureTile(icon: Icons.workspace_premium_outlined, label: 'Premium', onTap: onUpgrade),
      _FeatureTile(icon: Icons.help_outline_rounded, label: 'Help', onTap: onHelp),
    ];
    return SolidCard(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 16),
      child: GridView.count(
        crossAxisCount: 4,
        shrinkWrap: true,
        physics: const NeverScrollableScrollPhysics(),
        mainAxisSpacing: 16,
        childAspectRatio: 0.82,
        children: tiles,
      ),
    );
  }
}

class _FeatureTile extends StatelessWidget {
  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final int badge;
  const _FeatureTile({required this.icon, required this.label, required this.onTap, this.badge = 0});

  @override
  Widget build(BuildContext context) {
    return InkWell(
      borderRadius: BorderRadius.circular(12),
      onTap: onTap,
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Stack(
            clipBehavior: Clip.none,
            children: [
              AuroraIconTile(icon: icon, size: 46, iconSize: 22),
              if (badge > 0)
                Positioned(
                  right: -2,
                  top: -2,
                  child: Container(
                    padding: const EdgeInsets.all(4),
                    constraints: const BoxConstraints(minWidth: 18, minHeight: 18),
                    alignment: Alignment.center,
                    decoration: BoxDecoration(color: AppColors.danger, borderRadius: BorderRadius.circular(9), border: Border.all(color: AppColors.surface, width: 1.5)),
                    child: Text(badge > 9 ? '9+' : '$badge', style: AppText.number(9, weight: FontWeight.w700, color: Colors.white)),
                  ),
                ),
            ],
          ),
          const SizedBox(height: 8),
          Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, textAlign: TextAlign.center, style: AppText.caption(color: AppColors.textPrimary)),
        ],
      ),
    );
  }
}

class _SettingsGroup extends StatelessWidget {
  /// Widget, not _SettingRow — the group also holds toggle rows (e.g. dark mode).
  final List<Widget> rows;
  const _SettingsGroup({required this.rows});

  @override
  Widget build(BuildContext context) {
    final children = <Widget>[];
    for (var i = 0; i < rows.length; i++) {
      children.add(rows[i]);
      if (i < rows.length - 1) {
        children.add(Divider(height: 1, thickness: 1, color: AppColors.divider, indent: 50));
      }
    }
    return SolidCard(padding: EdgeInsets.zero, child: Column(children: children));
  }
}

/// Light/Dark switch. A manual choice — it deliberately does not follow the
/// system setting, so the app only changes when the user asks it to.
class _DarkModeRow extends ConsumerWidget {
  const _DarkModeRow();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final dark = ref.watch(themeControllerProvider);
    return InkWell(
      borderRadius: BorderRadius.circular(AppRadii.listRow),
      onTap: () => ref.read(themeControllerProvider.notifier).toggle(),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
        child: Row(
          children: [
            Icon(dark ? Icons.dark_mode_rounded : Icons.light_mode_rounded, color: AppColors.primary, size: 22),
            const SizedBox(width: 14),
            Expanded(child: Text('Dark mode', style: AppText.body())),
            Switch(
              value: dark,
              activeThumbColor: AppColors.primary,
              onChanged: (v) => ref.read(themeControllerProvider.notifier).set(v),
            ),
          ],
        ),
      ),
    );
  }
}

class _SettingRow extends StatelessWidget {
  final IconData icon;
  final String title;
  final VoidCallback onTap;
  final int badge;
  const _SettingRow({required this.icon, required this.title, required this.onTap, this.badge = 0});

  @override
  Widget build(BuildContext context) {
    return InkWell(
      borderRadius: BorderRadius.circular(AppRadii.listRow),
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 15),
        child: Row(
          children: [
            Icon(icon, color: AppColors.primary, size: 22),
            const SizedBox(width: 14),
            Expanded(child: Text(title, style: AppText.body())),
            if (badge > 0)
              Container(
                margin: const EdgeInsets.only(right: 6),
                padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                decoration: BoxDecoration(color: AppColors.danger, borderRadius: BorderRadius.circular(9)),
                child: Text(badge > 99 ? '99+' : '$badge', style: AppText.number(10, weight: FontWeight.w700, color: Colors.white)),
              ),
            Icon(Icons.chevron_right_rounded, color: AppColors.textTertiary, size: 22),
          ],
        ),
      ),
    );
  }
}
