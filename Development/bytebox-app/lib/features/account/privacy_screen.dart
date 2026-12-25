import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../core/session.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/glass.dart';
import 'last_seen_privacy_screen.dart';

/// Settings → Privacy. Controls who can see last-seen / online / profile photo,
/// whether read receipts are sent, and phone-number discoverability.
class PrivacyScreen extends ConsumerStatefulWidget {
  const PrivacyScreen({super.key});

  @override
  ConsumerState<PrivacyScreen> createState() => _PrivacyScreenState();
}

class _PrivacyScreenState extends ConsumerState<PrivacyScreen> {
  PrivacySettings? _p;
  String? _error;
  bool _deleting = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final p = await ref.read(apiClientProvider).getPrivacy();
      if (mounted) setState(() => _p = p);
    } catch (_) {
      if (mounted) setState(() => _error = 'Could not load privacy settings');
    }
  }

  Future<void> _save(Map<String, dynamic> change, PrivacySettings optimistic) async {
    setState(() => _p = optimistic);
    try {
      final p = await ref.read(apiClientProvider).updatePrivacy(change);
      if (mounted) setState(() => _p = p);
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not save')));
        _load();
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = _p;
    return AuroraScaffold(
      appBar: AppBar(title: Text('Privacy', style: AppText.title())),
      body: _error != null
          ? Center(child: Text(_error!, style: AppText.body(color: AppColors.textSecondary)))
          : p == null
              ? const Center(child: CircularProgressIndicator(color: AppColors.primary))
              : ListView(
                  padding: const EdgeInsets.fromLTRB(16, 12, 16, 40),
                  children: [
                    const SectionEyebrow('Who can see'),
                    const SizedBox(height: 10),
                    _NavRow(
                      icon: Icons.schedule_rounded,
                      title: 'Last Seen & Online',
                      value: _lastSeenLabel(p.lastSeen),
                      onTap: () => Navigator.of(context).push(
                        MaterialPageRoute(
                          builder: (_) => LastSeenPrivacyScreen(
                            initial: p,
                            onChanged: (np) {
                              if (mounted) setState(() => _p = np);
                            },
                          ),
                        ),
                      ),
                    ),
                    _VisibilityRow(
                      icon: Icons.account_circle_outlined,
                      title: 'Profile photo',
                      value: p.profilePhoto,
                      onChanged: (v) => _save({'profile_photo': v}, p.copyWith(profilePhoto: v)),
                    ),
                    const SizedBox(height: 22),
                    const SectionEyebrow('Phone number'),
                    const SizedBox(height: 10),
                    _VisibilityRow(
                      icon: Icons.phone_outlined,
                      title: 'Who can see my number',
                      subtitle: _phoneVisSubtitle(p.phoneVisibility),
                      value: p.phoneVisibility,
                      onChanged: (v) => _save({'phone_visibility': v}, p.copyWith(phoneVisibility: v)),
                    ),
                    _VisibilityRow(
                      icon: Icons.person_search_outlined,
                      title: 'Who can find me by my number',
                      subtitle: _phoneFindSubtitle(p.phoneFindable),
                      value: p.phoneFindable,
                      onChanged: (v) => _save({'phone_findable': v}, p.copyWith(phoneFindable: v)),
                    ),
                    const SizedBox(height: 22),
                    const SectionEyebrow('Other'),
                    const SizedBox(height: 10),
                    _SwitchRow(
                      icon: Icons.done_all_rounded,
                      title: 'Read receipts',
                      subtitle: 'If off, you won\'t send or see read receipts.',
                      value: p.readReceipts,
                      onChanged: (v) => _save({'read_receipts': v}, p.copyWith(readReceipts: v)),
                    ),
                    const SizedBox(height: 10),
                    _SwitchRow(
                      icon: Icons.person_search_rounded,
                      title: 'Show me in Suggested',
                      subtitle: 'Let ByteBox suggest your profile to other people.',
                      value: p.discoverable,
                      onChanged: (v) => _save({'discoverable': v}, p.copyWith(discoverable: v)),
                    ),
                    const SizedBox(height: 28),
                    const SectionEyebrow('Danger zone'),
                    const SizedBox(height: 10),
                    SolidCard(
                      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
                      onTap: _deleting ? null : _confirmDelete,
                      child: Row(
                        children: [
                          const Icon(Icons.delete_forever_rounded, size: 20, color: AppColors.danger),
                          const SizedBox(width: 14),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text('Delete account', style: AppText.body(color: AppColors.danger).copyWith(fontWeight: FontWeight.w700)),
                                const SizedBox(height: 2),
                                Text('Permanently remove your account and files.', style: AppText.caption(color: AppColors.textSecondary)),
                              ],
                            ),
                          ),
                          if (_deleting)
                            const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: AppColors.danger)),
                        ],
                      ),
                    ),
                  ],
                ),
    );
  }

  Future<void> _confirmDelete() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: AppColors.surface,
        title: Text('Delete account?', style: AppText.title()),
        content: Text(
          'This permanently deletes your account and removes your files from ByteBox. '
          'This cannot be undone.',
          style: AppText.body(color: AppColors.textSecondary),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text('Cancel', style: AppText.body(color: AppColors.textSecondary))),
          TextButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: Text('Delete', style: AppText.body(color: AppColors.danger).copyWith(fontWeight: FontWeight.w700)),
          ),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    setState(() => _deleting = true);
    try {
      await ref.read(apiClientProvider).deleteAccount();
      // Tokens are cleared by deleteAccount(); drop to signed-out so the root
      // gate routes back to the auth screen.
      ref.read(sessionProvider.notifier).clearSession();
    } catch (_) {
      if (mounted) {
        setState(() => _deleting = false);
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not delete account. Please try again.')));
      }
    }
  }
}

const _visLabels = {'everyone': 'Everyone', 'contacts': 'My contacts', 'nobody': 'Nobody'};

String _lastSeenLabel(String v) {
  switch (v) {
    case 'contacts':
      return 'My contacts';
    case 'contacts_except':
      return 'Contacts except…';
    case 'nobody':
      return 'Nobody';
    default:
      return 'Everyone';
  }
}

/// A tappable settings row that shows the current value and pushes a sub-screen.
class _NavRow extends StatelessWidget {
  final IconData icon;
  final String title;
  final String value;
  final VoidCallback onTap;
  const _NavRow({required this.icon, required this.title, required this.value, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: SolidCard(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
        onTap: onTap,
        child: Row(
          children: [
            Icon(icon, size: 20, color: AppColors.primary),
            const SizedBox(width: 14),
            Expanded(child: Text(title, style: AppText.body())),
            Text(value, style: AppText.body(color: AppColors.primary).copyWith(fontWeight: FontWeight.w600)),
            const SizedBox(width: 4),
            const Icon(Icons.chevron_right_rounded, size: 20, color: AppColors.textSecondary),
          ],
        ),
      ),
    );
  }
}

String _phoneVisSubtitle(String v) => switch (v) {
      'everyone' => 'Anyone can see your number on your profile.',
      'nobody' => 'Your number is hidden from everyone.',
      _ => 'Only your contacts can see your number.',
    };

String _phoneFindSubtitle(String v) => switch (v) {
      'everyone' => 'Anyone with your number can find you.',
      'nobody' => 'No one can find you by your number.',
      _ => 'Only your contacts can find you by your number.',
    };

class _VisibilityRow extends StatelessWidget {
  final IconData icon;
  final String title;
  final String? subtitle;
  final String value;
  final ValueChanged<String> onChanged;
  const _VisibilityRow({required this.icon, required this.title, this.subtitle, required this.value, required this.onChanged});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: SolidCard(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
        child: Row(
          children: [
            Icon(icon, size: 20, color: AppColors.primary),
            const SizedBox(width: 14),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(title, style: AppText.body()),
                  if (subtitle != null) ...[
                    const SizedBox(height: 2),
                    Text(subtitle!, style: AppText.caption(color: AppColors.textSecondary)),
                  ],
                ],
              ),
            ),
            DropdownButton<String>(
              value: value,
              underline: const SizedBox.shrink(),
              borderRadius: BorderRadius.circular(12),
              style: AppText.body(color: AppColors.primary).copyWith(fontWeight: FontWeight.w600),
              items: [
                for (final e in _visLabels.entries)
                  DropdownMenuItem(value: e.key, child: Text(e.value, style: AppText.body())),
              ],
              onChanged: (v) {
                if (v != null) onChanged(v);
              },
            ),
          ],
        ),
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
  const _SwitchRow({required this.icon, required this.title, required this.subtitle, required this.value, required this.onChanged});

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
