import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import 'channel_admins_screen.dart';
import 'channel_create.dart' show TgGroup, TgCellDivider, TgSectionHeader, ChannelSettingsScreen;
import 'channel_edit_screen.dart';
import 'channel_moderation_screens.dart';
import 'channel_recent_actions_screen.dart';
import 'channel_stats_screen.dart';
import 'channel_subscribers_screen.dart';
import 'realtime.dart';
import 'scheduled_posts_screen.dart';
import 'tg_theme.dart';

/// Telegram-style "Edit"/settings screen for a channel (admin only): name ·
/// photo · description entry, type + behaviour toggles, people/moderation rows
/// with counts, content tools, and the danger zone. Pops with the updated
/// Channel so the profile page can adopt changes.
class ChannelManageScreen extends ConsumerStatefulWidget {
  final Channel channel;
  const ChannelManageScreen({super.key, required this.channel});

  @override
  ConsumerState<ChannelManageScreen> createState() => _ChannelManageScreenState();
}

class _ChannelManageScreenState extends ConsumerState<ChannelManageScreen> {
  late Channel _ch = widget.channel;

  Future<void> _refresh() async {
    try {
      final fresh = await ref.read(apiClientProvider).getChannel(_ch.id);
      if (mounted) setState(() => _ch = fresh);
    } catch (_) {}
  }

  bool get _amOwner => _ch.myRole == 'owner';

  Future<void> _toggle(String what, bool v, Future<Channel> Function() call) async {
    final prev = _ch;
    setState(() {
      _ch = switch (what) {
        'approval' => _ch.copyWith(joinApproval: v),
        'comments' => _ch.copyWith(commentsEnabled: v),
        _ => _ch.copyWith(restrictSharing: v),
      };
    });
    try {
      final ch = await call();
      if (mounted) setState(() => _ch = ch);
    } catch (_) {
      if (mounted) {
        setState(() => _ch = prev);
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not update setting')));
      }
    }
  }

  Future<void> _openEdit() async {
    final updated = await Navigator.of(context).push<Channel>(
      MaterialPageRoute(builder: (_) => ChannelEditScreen(channel: _ch)),
    );
    if (updated != null && mounted) setState(() => _ch = updated);
  }

  Future<void> _openChannelType() async {
    final updated = await Navigator.of(context).push<Channel>(
      MaterialPageRoute(builder: (_) => ChannelSettingsScreen(channel: _ch, hasPhoto: _ch.hasAvatar)),
    );
    if (updated != null && mounted) setState(() => _ch = updated);
  }

  static const _autoDeleteOptions = <(String, int)>[
    ('Off', 0),
    ('1 day', 86400),
    ('1 week', 604800),
    ('1 month', 2592000),
  ];

  static String _autoDeleteLabel(int s) {
    for (final o in _autoDeleteOptions) {
      if (o.$2 == s) return o.$1;
    }
    return 'On';
  }

  Future<void> _openAutoDelete() async {
    final picked = await showModalBottomSheet<int>(
      context: context,
      backgroundColor: Colors.white,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(16))),
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 14, 16, 4),
              child: Text('Auto-Delete Posts', style: tgText(17, color: Tg.title, weight: FontWeight.w600, letterSpacing: 0)),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
              child: Text('Automatically delete posts after a set time.', style: tgText(13, color: Tg.subtitle, letterSpacing: 0)),
            ),
            for (final o in _autoDeleteOptions)
              ListTile(
                title: Text(o.$1, style: tgText(16, color: Tg.title, letterSpacing: 0)),
                trailing: _ch.autoDeleteSeconds == o.$2 ? const Icon(Icons.check_rounded, color: Tg.accent) : null,
                onTap: () => Navigator.pop(ctx, o.$2),
              ),
            const SizedBox(height: 8),
          ],
        ),
      ),
    );
    if (picked == null || picked == _ch.autoDeleteSeconds || !mounted) return;
    final messenger = ScaffoldMessenger.of(context);
    try {
      final ch = await ref.read(apiClientProvider).updateChannelAutoDelete(_ch.id, picked);
      if (mounted) setState(() => _ch = ch);
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not update auto-delete')));
    }
  }

  @override
  Widget build(BuildContext context) {
    final ch = _ch;
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) Navigator.of(context).pop(_ch);
      },
      child: Scaffold(
        backgroundColor: Tg.groupedBg,
        appBar: AppBar(
          backgroundColor: Tg.barBg,
          elevation: 0,
          scrolledUnderElevation: 0,
          leading: IconButton(icon: const Icon(Icons.arrow_back, color: Tg.title), onPressed: () => Navigator.of(context).pop(_ch)),
          title: Text('Channel Settings', style: tgText(17, color: Tg.title, weight: FontWeight.w600, letterSpacing: 0)),
        ),
        body: ListView(
          children: [
            const SizedBox(height: 14),
            TgGroup(children: [
              _InfoRow(icon: Icons.edit_outlined, label: 'Edit name, photo & description', onTap: _openEdit),
            ]),
            const TgSectionHeader('General'),
            TgGroup(children: [
              _InfoRow(icon: Icons.campaign_outlined, label: 'Channel Type', trailing: ch.isPublic ? 'Public' : 'Private', onTap: _openChannelType),
              const TgCellDivider(indent: 52),
              _SwitchRow(
                icon: Icons.mode_comment_outlined,
                label: 'Comments',
                subtitle: 'Let subscribers comment on posts.',
                value: ch.commentsEnabled,
                onChanged: (v) => _toggle('comments', v, () => ref.read(apiClientProvider).updateChannelSettings(_ch.id, commentsEnabled: v)),
              ),
              // Join approval is a private-channel feature only (invite-link
              // joiners). Public channels are open to anyone, so hide it there.
              if (!ch.isPublic) ...[
                const TgCellDivider(indent: 52),
                _SwitchRow(
                  icon: Icons.how_to_reg_outlined,
                  label: 'Approve new members',
                  subtitle: 'An admin must approve users who want to join the channel.',
                  value: ch.joinApproval,
                  onChanged: (v) => _toggle('approval', v, () => ref.read(apiClientProvider).updateChannelSettings(_ch.id, joinApproval: v)),
                ),
              ],
              const TgCellDivider(indent: 52),
              _SwitchRow(
                icon: Icons.do_not_disturb_alt_outlined,
                label: 'Restrict saving content',
                subtitle: 'Subscribers can view but not save, forward, or copy content.',
                value: ch.restrictSharing,
                onChanged: (v) => _toggle('restrict', v, () => ref.read(apiClientProvider).updateChannelSettings(_ch.id, restrictSharing: v)),
              ),
            ]),
            const TgSectionHeader('People'),
            TgGroup(children: [
              _InfoRow(
                icon: Icons.shield_outlined,
                label: 'Administrators',
                onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => AdministratorsScreen(channel: _ch))).then((_) => _refresh()),
              ),
              const TgCellDivider(indent: 52),
              _InfoRow(
                icon: Icons.people_alt_outlined,
                label: 'Subscribers',
                trailing: '${ch.subscribers}',
                onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => SubscribersScreen(channel: _ch))).then((_) => _refresh()),
              ),
              // Join Requests only apply to private, approval-gated channels
              // (guards against legacy public channels that still carry the flag).
              if (ch.joinApproval && !ch.isPublic) ...[
                const TgCellDivider(indent: 52),
                _InfoRow(
                  icon: Icons.person_add_alt_outlined,
                  label: 'Join Requests',
                  trailing: ch.pendingRequests > 0 ? '${ch.pendingRequests}' : null,
                  badge: ch.pendingRequests > 0,
                  onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => JoinRequestsScreen(channel: _ch))).then((_) => _refresh()),
                ),
              ],
              const TgCellDivider(indent: 52),
              _InfoRow(
                icon: Icons.block_outlined,
                label: 'Removed Users',
                onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => BannedUsersScreen(channel: _ch))),
              ),
            ]),
            const TgSectionHeader('Content'),
            TgGroup(children: [
              _InfoRow(
                icon: Icons.schedule_rounded,
                label: 'Scheduled Posts',
                onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => ScheduledPostsScreen(channelId: _ch.id))),
              ),
              const TgCellDivider(indent: 52),
              _InfoRow(icon: Icons.auto_delete_outlined, label: 'Auto-Delete', trailing: _autoDeleteLabel(ch.autoDeleteSeconds), onTap: _openAutoDelete),
            ]),
            const TgSectionHeader('Insights'),
            TgGroup(children: [
              _InfoRow(
                icon: Icons.insert_chart_outlined_rounded,
                label: 'Statistics',
                onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => ChannelStatsScreen(channelId: _ch.id, title: _ch.title))),
              ),
              const TgCellDivider(indent: 52),
              _InfoRow(
                icon: Icons.receipt_long_outlined,
                label: 'Recent Actions',
                onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => ChannelRecentActionsScreen(channelId: _ch.id))),
              ),
            ]),
            if (_amOwner) ...[
              const SizedBox(height: 22),
              TgGroup(children: [
                _InfoRow(
                  icon: Icons.delete_outline_rounded,
                  label: 'Delete Channel',
                  destructive: true,
                  onTap: () => deleteChannelFlow(context, ref, _ch),
                ),
              ]),
            ],
            const SizedBox(height: 28),
          ],
        ),
      ),
    );
  }
}

/// Type-to-confirm channel deletion. On success pops the whole stack back to
/// the root (the channel no longer exists). Shared by the profile ⋮ menu and
/// the settings danger zone.
Future<void> deleteChannelFlow(BuildContext context, WidgetRef ref, Channel ch) async {
  final messenger = ScaffoldMessenger.of(context);
  final nav = Navigator.of(context);
  final controller = TextEditingController();
  const phrase = 'delete channel';
  final ok = await showDialog<bool>(
    context: context,
    builder: (ctx) => StatefulBuilder(
      builder: (ctx, setLocal) {
        final match = controller.text.trim().toLowerCase() == phrase;
        return AlertDialog(
          backgroundColor: Colors.white,
          title: Text('Delete channel?', style: tgText(17, color: Tg.title, weight: FontWeight.w600)),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text('This permanently deletes the channel and all its posts for every subscriber. This can\'t be undone.',
                  style: tgText(14.5, color: Tg.subtitle)),
              const SizedBox(height: 14),
              Text('Type "$phrase" to confirm.', style: tgText(13.5, color: Tg.subtitle)),
              const SizedBox(height: 8),
              TextField(
                controller: controller,
                autofocus: true,
                autocorrect: false,
                enableSuggestions: false,
                onChanged: (_) => setLocal(() {}),
                style: tgText(15.5, color: Tg.title, letterSpacing: 0),
                decoration: InputDecoration(
                  hintText: phrase,
                  hintStyle: tgText(15, color: Tg.placeholder, letterSpacing: 0),
                  isDense: true,
                  filled: true,
                  fillColor: Tg.searchBg,
                  contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                  border: OutlineInputBorder(borderRadius: BorderRadius.circular(10), borderSide: BorderSide.none),
                  enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(10), borderSide: BorderSide.none),
                  focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(10), borderSide: const BorderSide(color: Tg.destructive)),
                ),
              ),
            ],
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text('Cancel', style: tgText(15, color: Tg.subtitle))),
            TextButton(
              onPressed: match ? () => Navigator.pop(ctx, true) : null,
              child: Text('Delete', style: tgText(15, color: match ? Tg.destructive : Tg.placeholder, weight: FontWeight.w700)),
            ),
          ],
        );
      },
    ),
  );
  controller.dispose();
  if (ok != true) return;
  try {
    await ref.read(apiClientProvider).deleteChannel(ch.id);
    ref.invalidate(myChannelsProvider);
    nav.popUntil((r) => r.isFirst);
  } catch (_) {
    messenger.showSnackBar(const SnackBar(content: Text('Could not delete channel')));
  }
}

class _InfoRow extends StatelessWidget {
  final IconData icon;
  final String label;
  final String? trailing;
  final bool destructive;
  final bool badge;
  final VoidCallback? onTap;
  const _InfoRow({required this.icon, required this.label, this.trailing, this.destructive = false, this.badge = false, this.onTap});
  @override
  Widget build(BuildContext context) {
    final titleColor = destructive ? Tg.destructive : Tg.title;
    final iconColor = destructive ? Tg.destructive : Tg.icon;
    return InkWell(
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 13, 16, 13),
        child: Row(children: [
          Icon(icon, size: 22, color: iconColor),
          const SizedBox(width: 14),
          Expanded(child: Text(label, style: tgText(16, color: titleColor, letterSpacing: 0))),
          if (trailing != null)
            badge
                ? Container(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                    decoration: BoxDecoration(color: Tg.accent, borderRadius: BorderRadius.circular(11)),
                    child: Text(trailing!, style: tgText(14, color: Colors.white, weight: FontWeight.w600, letterSpacing: 0)),
                  )
                : Text(trailing!, style: tgText(16, color: Tg.accent, letterSpacing: 0)),
        ]),
      ),
    );
  }
}

class _SwitchRow extends StatelessWidget {
  final IconData icon;
  final String label;
  final String subtitle;
  final bool value;
  final ValueChanged<bool> onChanged;
  const _SwitchRow({required this.icon, required this.label, required this.subtitle, required this.value, required this.onChanged});
  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 10, 12, 10),
      child: Row(children: [
        Icon(icon, size: 22, color: Tg.icon),
        const SizedBox(width: 14),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(label, style: tgText(16, color: Tg.title, letterSpacing: 0)),
            const SizedBox(height: 2),
            Text(subtitle, style: tgText(13, color: Tg.subtitle, height: 1.25, letterSpacing: 0)),
          ]),
        ),
        Switch(value: value, activeThumbColor: Tg.accent, onChanged: onChanged),
      ]),
    );
  }
}
