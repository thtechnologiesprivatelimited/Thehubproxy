import 'dart:io';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/api_client.dart';
import '../billing/purchases_service.dart';
import '../../core/models.dart';
import '../../core/session.dart';
import '../../theme/theme_controller.dart';
import '../stories/stories_bar.dart' show storiesProvider;
import '../stories/story_viewer_screen.dart';
import 'appearance_screen.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/glass.dart';
import '../../widgets/username_field.dart';
import '../backup/backup_screen.dart';
import '../billing/pricing_screen.dart';
import '../files/file_ops_ui.dart';
import '../files/files_providers.dart';
import '../notifications/notifications_screen.dart';
import 'notification_settings_screen.dart';
import '../referral/referral_screen.dart';
import '../shared/shared_screen.dart';
import '../trash/trash_screen.dart';
import '../chat/qr_connect.dart';
import '../upload/upload_manager_screen.dart';
import 'privacy_screen.dart';
import 'change_password_screen.dart';
import 'sessions_screen.dart';
import '../stories/stories_bar.dart';
import 'upload_preferences_screen.dart';

/// The 'Me' tab — a dense, TeraBox-familiar profile hub. Identity card (avatar
/// upload + name edit), upgrade banner, storage card, a functional feature grid,
/// grouped settings, and sign out.
class AccountScreen extends ConsumerStatefulWidget {
  const AccountScreen({super.key});

  @override
  ConsumerState<AccountScreen> createState() => _AccountScreenState();
}

class _AccountScreenState extends ConsumerState<AccountScreen> {
  final _scroll = ScrollController();
  final _settingsKey = GlobalKey();

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  /// Settings live on this screen rather than behind a push, so the Settings
  /// card carries the reader to the section instead of opening a duplicate of
  /// it somewhere else.
  void _jumpToSettings() {
    final ctx = _settingsKey.currentContext;
    if (ctx == null) return;
    Scrollable.ensureVisible(ctx, duration: const Duration(milliseconds: 320), curve: Curves.easeOutCubic, alignment: 0.02);
  }

  @override
  Widget build(BuildContext context) {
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
        controller: _scroll,
        padding: const EdgeInsets.fromLTRB(20, 8, 20, 24),
        children: [
          // QR sits in the header, where the reference puts it — it is how you
          // get added to someone's contacts standing next to them, and it was
          // row three of thirteen in the settings list. The screen needs no
          // "Me" title: a face this size says whose profile it is.
          Row(children: [
            _HeaderIconButton(
              icon: Icons.qr_code_rounded,
              tooltip: 'My QR code',
              onTap: () => push(const ProfileQrScreen()),
            ),
            const Spacer(),
          ]),
          const SizedBox(height: 4),

          enter(_ProfileHeader(user: user, onAvatar: pickAvatar, onEditName: editName)),
          const SizedBox(height: 16),

          // The three things anyone opens this screen to do. They were a 14px
          // pencil, a 14px camera badge, and a section header below the fold —
          // the likeliest actions rendered as the smallest targets on the page.
          enter(Row(children: [
            Expanded(child: _ActionCard(icon: Icons.add_a_photo_outlined, label: 'Set Photo', onTap: pickAvatar)),
            const SizedBox(width: 10),
            Expanded(child: _ActionCard(icon: Icons.edit_outlined, label: 'Edit Info', onTap: editName)),
            const SizedBox(width: 10),
            Expanded(child: _ActionCard(icon: Icons.settings_outlined, label: 'Settings', onTap: _jumpToSettings)),
          ])),
          const SizedBox(height: 14),

          enter(_ContactCard(user: user)),
          const SizedBox(height: 14),

          // Nikhil's store gate, kept: without a purchase path the banner
          // funnels into a paywall with a dead Buy button, which is an App
          // Store 2.3.x rejection surface.
          if (!user.isPremium && ref.read(purchasesServiceProvider).available) ...[
            enter(_PremiumBanner(onTap: () => push(const PricingScreen(source: 'account_banner')))),
            const SizedBox(height: 14),
          ],

          enter(_StorageCard(user: user)),
          const SizedBox(height: 24),

          const SectionEyebrow('My stories'),
          enter(const _MyStories()),
          const SizedBox(height: 24),

          const SectionEyebrow('Quick access'),
          // Alerts, Password and Devices came out: each was a second copy of a
          // row in the Settings list directly below, so "quick access" was
          // shortcutting the reader to somewhere they could already see.
          // Premium came out too — it was the third Premium control on one
          // screen, after the banner and the plan chip.
          enter(_FeatureGrid(
            onBackup: () => push(const BackupScreen()),
            onTrash: () => push(const TrashScreen()),
            onReferral: () => push(const ReferralScreen()),
            onHelp: () => _openUrl(context, 'mailto:help@byteboxapp.com'),
          )),
          const SizedBox(height: 24),

          SectionEyebrow('Settings', key: _settingsKey),
          enter(_SettingsGroup(
            rows: [
              const _DarkModeRow(),
              // Still on a generated handle: invite them to pick a real one
              // (the same nudge the first-run screen makes, for anyone who
              // postponed it there).
              _SettingRow(
                icon: Icons.alternate_email_rounded,
                title: user.usernameIsAuto
                    ? 'Pick your username'
                    : (user.username != null ? '@${user.username}' : 'Set a username'),
                subtitle: user.usernameIsAuto ? 'People see you as @${user.username}' : null,
                onTap: editUsername,
              ),
              _SettingRow(icon: Icons.qr_code_rounded, title: 'My QR code', onTap: () => push(const ProfileQrScreen())),
              _SettingRow(icon: Icons.notifications_none_rounded, title: 'Notifications', badge: unread, onTap: () => push(const NotificationsScreen())),
              _SettingRow(icon: Icons.notifications_active_outlined, title: 'Notification Settings', onTap: () => push(const NotificationSettingsScreen())),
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
  late final TextEditingController _ctl = TextEditingController(text: widget.current);

  /// Format + availability live in the shared [UsernameField]; the dialog only
  /// keeps the latest verdict so Save can enable itself.
  UsernameStatus _status = const UsernameStatus();

  @override
  void dispose() {
    _ctl.dispose();
    super.dispose();
  }

  void _save() {
    if (!_status.canSubmit) return;
    Navigator.pop(context, _status.value);
  }

  @override
  Widget build(BuildContext context) {
    final canSave = _status.canSubmit;
    return AlertDialog(
      backgroundColor: AppColors.surface,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.card)),
      title: Text('Username', style: AppText.title()),
      content: UsernameField(
        controller: _ctl,
        current: widget.current,
        autofocus: true,
        onSubmitted: _save,
        onStatus: (s) {
          if (mounted) setState(() => _status = s);
        },
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: Text('Cancel', style: AppText.body(color: AppColors.textSecondary))),
        TextButton(
          onPressed: canSave ? _save : null,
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
class _ProfileHeader extends ConsumerWidget {
  final User user;
  final VoidCallback onAvatar;
  final VoidCallback onEditName;
  const _ProfileHeader({required this.user, required this.onAvatar, required this.onEditName});

  /// Your own active story, or null. Kept here rather than in the chat list
  /// because the list shows CONVERSATIONS — your own story belongs on your own
  /// picture, which is also where Instagram puts it.
  StoryGroup? _myStory(WidgetRef ref) {
    final groups = ref.watch(storiesProvider).asData?.value ?? const <StoryGroup>[];
    for (final g in groups) {
      if (g.isSelf) return g;
    }
    return null;
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final myStory = _myStory(ref);
    final name = user.displayName.isNotEmpty ? user.displayName : 'ByteBox User';
    final hasAvatar = user.avatarUrl != null && user.avatarUrl!.isNotEmpty;

    // Centred and large. The profile's subject was a 60px thumbnail sharing a
    // row with two lines of grey text; the reference gives the face the top of
    // the screen, which is the whole reason the screen exists.
    return Column(
      children: [
          GestureDetector(
            // With a live story the tap OPENS it; the camera badge below still
            // changes your picture, so neither action loses its home.
            onTap: myStory == null
                ? onAvatar
                : () {
                    final groups = ref.read(storiesProvider).asData?.value ?? const <StoryGroup>[];
                    final i = groups.indexOf(myStory);
                    if (i < 0) return;
                    Navigator.of(context)
                        .push(MaterialPageRoute(
                          fullscreenDialog: true,
                          builder: (_) => StoryViewerScreen(groups: groups, initialGroup: i),
                        ))
                        .then((_) => ref.invalidate(storiesProvider));
                  },
            child: Stack(
              children: [
                Container(
                  // The ring is drawn as a border outside the picture, so the
                  // avatar is the same size with or without a story.
                  decoration: myStory == null
                      ? null
                      : BoxDecoration(
                          shape: BoxShape.circle,
                          border: Border.all(color: AppColors.primary, width: 2.4),
                        ),
                  padding: myStory == null ? EdgeInsets.zero : const EdgeInsets.all(2.5),
                  child: Container(
                  width: myStory == null ? 104 : 96,
                  height: myStory == null ? 104 : 96,
                  alignment: Alignment.center,
                  clipBehavior: Clip.antiAlias,
                  decoration: BoxDecoration(shape: BoxShape.circle, gradient: AppGradients.button),
                  child: hasAvatar
                      ? CachedNetworkImage(
                          imageUrl: user.avatarUrl!,
                          width: myStory == null ? 104 : 96,
                          height: myStory == null ? 104 : 96,
                          fit: BoxFit.cover,
                          errorWidget: (_, _, _) => Text(user.initial, style: AppText.number(40, weight: FontWeight.w700, color: AppColors.textOnAccent)),
                        )
                      : Text(user.initial, style: AppText.number(24, weight: FontWeight.w700, color: AppColors.textOnAccent)),
                ),
                ),
                Positioned(
                  right: 0,
                  bottom: 0,
                  child: Container(
                    padding: const EdgeInsets.all(3),
                    decoration: BoxDecoration(shape: BoxShape.circle, color: AppColors.surface),
                    child: Icon(Icons.photo_camera_rounded, size: 18, color: AppColors.primary),
                  ),
                ),
              ],
            ),
          ),
        const SizedBox(height: 12),
        Text(name, maxLines: 1, overflow: TextOverflow.ellipsis, textAlign: TextAlign.center, style: AppText.h1()),
        const SizedBox(height: 2),
        // The status line the profile never had. Your handle is the useful half
        // — it is what other people type to find you.
        Text(
          user.username != null && user.username!.isNotEmpty ? '@${user.username} · online' : 'online',
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: AppText.caption(),
        ),
        const SizedBox(height: 10),
        // The chip is tappable so pricing stays reachable once you are premium
        // and the upsell banner has gone.
        Consumer(
          builder: (_, ref, _) {
            final chip = _PlanChip(premium: user.isPremium);
            if (!ref.read(purchasesServiceProvider).available) return chip;
            return GestureDetector(
              onTap: () => Navigator.of(context).push(
                MaterialPageRoute(builder: (_) => const PricingScreen(source: 'account_plan_chip')),
              ),
              child: chip,
            );
          },
        ),
      ],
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
  final VoidCallback onBackup;
  final VoidCallback onTrash;
  final VoidCallback onReferral;
  final VoidCallback onHelp;
  const _FeatureGrid({
    required this.onBackup,
    required this.onTrash,
    required this.onReferral,
    required this.onHelp,
  });

  @override
  Widget build(BuildContext context) {
    final tiles = <_FeatureTile>[
      _FeatureTile(icon: Icons.cloud_upload_outlined, label: 'Backup', onTap: onBackup),
      _FeatureTile(icon: Icons.delete_outline_rounded, label: 'Recycle Bin', onTap: onTrash),
      _FeatureTile(icon: Icons.card_giftcard_rounded, label: 'Invite', onTap: onReferral),
      _FeatureTile(icon: Icons.help_outline_rounded, label: 'Help', onTap: onHelp),
    ];
    // A Row, not a GridView. The grid existed to wrap eight tiles onto two
    // lines; with four it laid out a second row's worth of height and left it
    // blank, so a third of the card read as a section that had failed to load.
    // Four items on one line is a Row, and a Row cannot invent a row.
    return SolidCard(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 14),
      child: Row(children: [for (final t in tiles) Expanded(child: t)]),
    );
  }
}

class _FeatureTile extends StatelessWidget {
  final IconData icon;
  final String label;
  final VoidCallback onTap;
  const _FeatureTile({required this.icon, required this.label, required this.onTap});
  static const int badge = 0;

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
/// Opens Appearance. Replaces the standalone Dark-mode switch that used to sit
/// here: the toggle now lives beside the wallpaper picker, so every look-and-feel
/// setting is in one place instead of one being in Account and the rest nowhere.
class _DarkModeRow extends ConsumerWidget {
  const _DarkModeRow();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final dark = ref.watch(themeControllerProvider);
    return InkWell(
      borderRadius: BorderRadius.circular(AppRadii.listRow),
      onTap: () => Navigator.of(context).push(
        MaterialPageRoute(builder: (_) => const AppearanceScreen()),
      ),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
        child: Row(
          children: [
            Icon(Icons.palette_outlined, color: AppColors.primary, size: 22),
            const SizedBox(width: 14),
            Expanded(child: Text('Appearance', style: AppText.body())),
            Text(dark ? 'Night' : 'Day', style: AppText.caption(color: AppColors.textTertiary)),
            const SizedBox(width: 6),
            Icon(Icons.chevron_right_rounded, color: AppColors.textTertiary, size: 20),
          ],
        ),
      ),
    );
  }
}

class _SettingRow extends StatelessWidget {
  final IconData icon;
  final String title;

  /// Optional second line, for rows that need to say why they're worth a tap.
  final String? subtitle;
  final VoidCallback onTap;
  final int badge;
  const _SettingRow({required this.icon, required this.title, this.subtitle, required this.onTap, this.badge = 0});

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
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(title, style: AppText.body()),
                  if (subtitle != null) ...[
                    const SizedBox(height: 2),
                    Text(subtitle!, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.caption(color: AppColors.textTertiary)),
                  ],
                ],
              ),
            ),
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

/// A bare icon button for the screen's header strip.
class _HeaderIconButton extends StatelessWidget {
  final IconData icon;
  final String tooltip;
  final VoidCallback onTap;
  const _HeaderIconButton({required this.icon, required this.tooltip, required this.onTap});

  @override
  Widget build(BuildContext context) => Tooltip(
        message: tooltip,
        child: InkResponse(
          onTap: onTap,
          radius: 24,
          child: Padding(padding: const EdgeInsets.all(6), child: Icon(icon, size: 26, color: AppColors.textSecondary)),
        ),
      );
}

/// One of the three equal cards under the identity block.
class _ActionCard extends StatelessWidget {
  final IconData icon;
  final String label;
  final VoidCallback onTap;
  const _ActionCard({required this.icon, required this.label, required this.onTap});

  @override
  Widget build(BuildContext context) => SolidCard(
        padding: const EdgeInsets.symmetric(vertical: 14),
        onTap: onTap,
        child: Column(
          children: [
            Icon(icon, size: 24, color: AppColors.textPrimary),
            const SizedBox(height: 7),
            Text(label, style: AppText.caption(color: AppColors.textPrimary).copyWith(fontWeight: FontWeight.w600)),
          ],
        ),
      );
}

/// The account's phone or email, spaced and labelled.
///
/// It was an unspaced thirteen-digit run in secondary grey — the account's
/// primary identifier, rendered as the least legible text on the screen.
class _ContactCard extends StatelessWidget {
  final User user;
  const _ContactCard({required this.user});

  @override
  Widget build(BuildContext context) {
    final phone = user.phone ?? '';
    final email = user.email ?? '';
    final usePhone = phone.isNotEmpty;
    final value = usePhone ? formatPhone(phone) : email;
    if (value.isEmpty) return const SizedBox.shrink();
    return SolidCard(
      padding: const EdgeInsets.fromLTRB(16, 13, 16, 13),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(value, style: AppText.title().copyWith(fontWeight: FontWeight.w600)),
          const SizedBox(height: 2),
          Text(usePhone ? 'Mobile' : 'Email', style: AppText.caption()),
        ],
      ),
    );
  }
}

/// Puts a space between a dialling code and the local number: +919691260500
/// reads as +91 9691260500.
///
/// The split assumes a ten-digit local part, which is right for India and for
/// most of what this app sees. Anything that does not look like `+` followed by
/// more than ten digits is returned untouched — a number spaced in the wrong
/// place is worse than one not spaced at all.
String formatPhone(String raw) {
  final t = raw.trim();
  if (!t.startsWith('+')) return t;
  final digits = t.substring(1);
  if (digits.length <= 10 || !RegExp(r'^\d+$').hasMatch(digits)) return t;
  final cut = digits.length - 10;
  return '+${digits.substring(0, cut)} ${digits.substring(cut)}';
}

/// The stories you have live, as a strip — the profile had no view of your own
/// content at all, only a ring on your avatar that opened the viewer.
class _MyStories extends ConsumerWidget {
  const _MyStories();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final groups = ref.watch(storiesProvider).asData?.value ?? const <StoryGroup>[];
    final mineIdx = groups.indexWhere((g) => g.isSelf);
    final items = mineIdx < 0 ? const <StoryItem>[] : groups[mineIdx].items;
    final api = ref.read(apiClientProvider);

    return SolidCard(
      padding: const EdgeInsets.fromLTRB(14, 14, 14, 14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (items.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 6),
              child: Text('Nothing live right now. Stories disappear after 24 hours.', style: AppText.caption()),
            )
          else
            SizedBox(
              height: 108,
              child: ListView.separated(
                scrollDirection: Axis.horizontal,
                itemCount: items.length,
                separatorBuilder: (_, _) => const SizedBox(width: 8),
                itemBuilder: (_, i) => _StoryThumb(
                  item: items[i],
                  url: api.storyMediaUrl(items[i].id),
                  // The viewer starts at the group, not a specific item — it
                  // takes no item index, and inventing one here would be a
                  // parameter that silently does nothing.
                  onTap: () => Navigator.of(context)
                      .push(MaterialPageRoute(
                        fullscreenDialog: true,
                        builder: (_) => StoryViewerScreen(groups: groups, initialGroup: mineIdx),
                      ))
                      .then((_) => ref.invalidate(storiesProvider)),
                ),
              ),
            ),
          const SizedBox(height: 12),
          Center(
            child: FilledButton.icon(
              onPressed: () => addStory(context, ref).then((_) => ref.invalidate(storiesProvider)),
              icon: const Icon(Icons.photo_camera_rounded, size: 19),
              label: const Text('Add a story'),
              style: FilledButton.styleFrom(
                backgroundColor: AppColors.primary,
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(22)),
                padding: const EdgeInsets.symmetric(horizontal: 26, vertical: 12),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _StoryThumb extends ConsumerWidget {
  final StoryItem item;
  final String url;
  final VoidCallback onTap;
  const _StoryThumb({required this.item, required this.url, required this.onTap});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return GestureDetector(
      onTap: onTap,
      child: FutureBuilder<Map<String, String>>(
        future: ref.read(apiClientProvider).authHeaders(),
        builder: (_, snap) {
          final placeholder = Container(
            width: 78,
            height: 108,
            decoration: BoxDecoration(color: AppColors.bannerTint, borderRadius: BorderRadius.circular(12)),
            child: Icon(item.isVideo ? Icons.videocam_rounded : Icons.photo_rounded, color: AppColors.primary),
          );
          if (snap.data == null) return placeholder;
          return ClipRRect(
            borderRadius: BorderRadius.circular(12),
            child: CachedNetworkImage(
              imageUrl: url,
              httpHeaders: snap.data,
              width: 78,
              height: 108,
              fit: BoxFit.cover,
              placeholder: (_, _) => placeholder,
              errorWidget: (_, _, _) => placeholder,
            ),
          );
        },
      ),
    );
  }
}
