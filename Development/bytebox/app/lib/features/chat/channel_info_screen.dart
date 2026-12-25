import 'dart:io' show Platform;

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../core/session.dart';
import 'channel_admins_screen.dart';
import 'channel_create.dart' show TgGroup, TgCellDivider;
import 'channel_edit_screen.dart';
import 'channel_invites_screen.dart';
import 'channel_manage_screen.dart';
import 'channel_search_screen.dart';
import 'channel_shortcut.dart';
import 'share_sheet.dart';
import 'channel_subscribers_screen.dart';
import 'realtime.dart';
import '../stories/stories_bar.dart' show addStory;
import 'shared_media_tabs.dart';
import 'tg_theme.dart';

/// Telegram-style channel detail screen: big avatar, name, type, an action row
/// (Mute · Share), and info + admin rows. Opened by tapping the channel header.
class ChannelInfoScreen extends ConsumerStatefulWidget {
  final Channel channel;
  final bool isAdmin;
  const ChannelInfoScreen({super.key, required this.channel, required this.isAdmin});

  @override
  ConsumerState<ChannelInfoScreen> createState() => _ChannelInfoScreenState();
}

class _ChannelInfoScreenState extends ConsumerState<ChannelInfoScreen> {
  late Channel _ch = widget.channel;
  int? _adminCount; // owner + admins, for the Administrators row badge
  Map<String, String>? _headers; // auth headers for the shared-media tabs

  @override
  void initState() {
    super.initState();
    // The channel may arrive from a list without the settings fields (role,
    // flags, pending count) — refresh to populate them.
    _refresh();
    ref.read(apiClientProvider).authHeaders().then((h) {
      if (mounted) setState(() => _headers = h);
    });
  }

  Future<void> _refresh() async {
    final api = ref.read(apiClientProvider);
    try {
      final fresh = await api.getChannel(_ch.id);
      if (mounted) setState(() => _ch = fresh);
    } catch (_) {}
    try {
      final members = await api.listChannelMembers(_ch.id);
      if (mounted) setState(() => _adminCount = members.where((m) => m.isAdmin).length);
    } catch (_) {/* not privileged — row shows without a count */}
  }

  /// Opens the consolidated Channel Settings screen and adopts its changes.
  Future<void> _openManage() async {
    final updated = await Navigator.of(context).push<Channel>(
      MaterialPageRoute(builder: (_) => ChannelManageScreen(channel: _ch)),
    );
    if (updated != null && mounted) setState(() => _ch = updated);
  }

  Future<void> _report() async {
    final reason = await showModalBottomSheet<String>(
      context: context,
      backgroundColor: Colors.white,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(16))),
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 16, 16, 4),
              child: Text('Report channel', style: tgText(17, color: Tg.title, weight: FontWeight.w600, letterSpacing: 0)),
            ),
            for (final r in const ['Spam', 'Violence', 'Child abuse', 'Illegal goods', 'Other'])
              ListTile(
                title: Text(r, style: tgText(16, color: Tg.title, letterSpacing: 0)),
                onTap: () => Navigator.pop(ctx, r),
              ),
            const SizedBox(height: 8),
          ],
        ),
      ),
    );
    if (reason == null) return;
    final messenger = ScaffoldMessenger.of(context);
    try {
      await ref.read(apiClientProvider).reportChannel(_ch.id, reason: reason);
      messenger.showSnackBar(const SnackBar(content: Text('Thanks — your report was submitted')));
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not submit report')));
    }
  }

  Future<void> _toggleMute() async {
    final want = !_ch.muted;
    setState(() => _ch = _ch.copyWith(muted: want));
    final messenger = ScaffoldMessenger.of(context);
    try {
      await ref.read(apiClientProvider).setChannelMuted(_ch.id, want);
    } catch (_) {
      if (mounted) setState(() => _ch = _ch.copyWith(muted: !want));
      messenger.showSnackBar(const SnackBar(content: Text('Could not update notifications')));
    }
  }

  Future<void> _shareInvite() async {
    final messenger = ScaffoldMessenger.of(context);
    try {
      final url = await ref.read(apiClientProvider).createChannelInvite(_ch.id);
      if (!mounted) return;
      await showShareSheet(context, text: url, subject: 'Join ${_ch.title} on ByteBox');
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not create invite link')));
    }
  }

  Future<void> _copyLink() async {
    final link = _ch.handle != null ? 'byteboxapp.com/${_ch.handle}' : null;
    if (link == null) return;
    await Clipboard.setData(ClipboardData(text: link));
    if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Link copied to clipboard')));
  }

  bool get _amOwner => ref.read(sessionProvider).user?.id == _ch.ownerId;

  // Admin controls show for the owner and any admin (role arrives via the
  // on-init channel refresh; widget.isAdmin is the owner-only upstream hint).
  bool get _isManager => widget.isAdmin || _amOwner || _ch.myRole == 'admin' || _ch.myRole == 'owner';

  Future<void> _addToHome() async {
    final messenger = ScaffoldMessenger.of(context);
    final ok = await ChannelShortcut.pin(_ch.id, _ch.title);
    if (!ok && mounted) {
      messenger.showSnackBar(const SnackBar(content: Text('Home-screen shortcuts aren\'t supported here')));
    }
  }

  Future<void> _leave() async {
    final messenger = ScaffoldMessenger.of(context);
    final nav = Navigator.of(context);
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: Colors.white,
        title: Text('Leave channel?', style: tgText(17, color: Tg.title, weight: FontWeight.w600)),
        content: Text('You\'ll stop receiving posts from ${_ch.title}. You can rejoin later.', style: tgText(15, color: Tg.subtitle)),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text('Cancel', style: tgText(15, color: Tg.subtitle))),
          TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text('Leave', style: tgText(15, color: Tg.destructive, weight: FontWeight.w700))),
        ],
      ),
    );
    if (ok != true) return;
    try {
      await ref.read(apiClientProvider).unsubscribeChannel(_ch.id);
      ref.invalidate(myChannelsProvider);
      nav.popUntil((r) => r.isFirst);
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not leave channel')));
    }
  }

  void _openInvites() {
    Navigator.of(context).push(MaterialPageRoute(builder: (_) => ChannelInvitesScreen(channel: _ch)));
  }

  void _openAdmins() {
    Navigator.of(context).push(MaterialPageRoute(builder: (_) => AdministratorsScreen(channel: _ch)));
  }

  void _openSubscribers() {
    Navigator.of(context).push(MaterialPageRoute(builder: (_) => SubscribersScreen(channel: _ch))).then((_) => _refresh());
  }

  /// Opens the Telegram-style edit screen (name · photo · description) and
  /// adopts the updated channel it returns.
  Future<void> _openEdit() async {
    final updated = await Navigator.of(context).push<Channel>(
      MaterialPageRoute(builder: (_) => ChannelEditScreen(channel: _ch)),
    );
    if (updated != null && mounted) {
      setState(() => _ch = updated);
    }
  }

  @override
  Widget build(BuildContext context) {
    final ch = _ch;
    return Scaffold(
      backgroundColor: Tg.groupedBg,
      appBar: AppBar(
        backgroundColor: Tg.groupedBg,
        elevation: 0,
        scrolledUnderElevation: 0,
        leading: IconButton(icon: Icon(Icons.arrow_back, color: Tg.title), onPressed: () => Navigator.of(context).pop(_ch)),
        actions: [
          if (_isManager)
            IconButton(icon: Icon(Icons.edit_outlined, color: Tg.accent), tooltip: 'Edit', onPressed: _openEdit),
          if (Platform.isAndroid || _amOwner || _ch.subscribed)
            PopupMenuButton<String>(
              icon: Icon(Icons.more_vert, color: Tg.title),
              color: Colors.white,
              onSelected: (v) {
                if (v == 'home') _addToHome();
                if (v == 'delete') deleteChannelFlow(context, ref, _ch);
                if (v == 'leave') _leave();
              },
              itemBuilder: (_) => [
                if (Platform.isAndroid)
                  PopupMenuItem(
                    value: 'home',
                    child: Row(children: [
                      Icon(Icons.add_to_home_screen_outlined, size: 20, color: Tg.title),
                      const SizedBox(width: 12),
                      Text('Add to Home Screen', style: tgText(15, color: Tg.title, letterSpacing: 0)),
                    ]),
                  ),
                if (_amOwner)
                  PopupMenuItem(
                    value: 'delete',
                    child: Row(children: [
                      Icon(Icons.delete_outline_rounded, size: 20, color: Tg.destructive),
                      const SizedBox(width: 12),
                      Text('Delete Channel', style: tgText(15, color: Tg.destructive, letterSpacing: 0)),
                    ]),
                  )
                else if (_ch.subscribed)
                  PopupMenuItem(
                    value: 'leave',
                    child: Row(children: [
                      Icon(Icons.logout_rounded, size: 20, color: Tg.destructive),
                      const SizedBox(width: 12),
                      Text('Leave Channel', style: tgText(15, color: Tg.destructive, letterSpacing: 0)),
                    ]),
                  ),
              ],
            ),
        ],
      ),
      body: ListView(
        children: [
          // Header: avatar + name + type, on the page background.
          //
          // This sat on a full-bleed white block with grey action buttons cut
          // into it — the exact inverse of the user profile, where the header
          // is bare and the actions are white cards floating on grey. Two
          // screens showing the same kind of thing, one of them inside out.
          // Tight to the bar. With the bar and the page now the same colour the
          // seam is gone, and the old 6px reserve just left the avatar floating
          // below an invisible line.
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 20),
            child: Column(
              children: [
                GestureDetector(onTap: _isManager ? _openEdit : null, child: _bigAvatar(ch)),
                const SizedBox(height: 14),
                Text(ch.title, textAlign: TextAlign.center, style: tgText(22, color: Tg.title, weight: FontWeight.w600, letterSpacing: 0)),
                const SizedBox(height: 4),
                Text(ch.isPublic ? 'public channel' : 'private channel', style: tgText(14, color: Tg.subtitle, letterSpacing: 0)),
                const SizedBox(height: 18),
                // Action pills (Telegram profile row).
                Row(
                  children: [
                    // Story sits where Search used to. Search still lives in the
                    // channel view's own header, so nothing was lost; posting a
                    // story is the action an admin actually comes here for.
                    // Non-admins cannot post, so they keep Search here.
                    Expanded(
                      child: _isManager
                          ? _ActionButton(
                              icon: Icons.add_circle_outline_rounded,
                              label: 'Story',
                              onTap: () => addStory(context, ref, channelId: ch.id, channelIsPublic: ch.isPublic),
                            )
                          : _ActionButton(
                              icon: Icons.search_rounded,
                              label: 'Search',
                              onTap: () => Navigator.of(context)
                                  .push(MaterialPageRoute(builder: (_) => ChannelSearchScreen(channelId: ch.id)))),
                    ),
                    const SizedBox(width: 10),
                    Expanded(child: _ActionButton(icon: ch.muted ? Icons.notifications_off_outlined : Icons.notifications_outlined, label: ch.muted ? 'Unmute' : 'Mute', onTap: _toggleMute)),
                    const SizedBox(width: 10),
                    Expanded(child: _ActionButton(icon: Icons.reply_rounded, label: 'Share', onTap: _shareInvite)),
                  ],
                ),
              ],
            ),
          ),
          const SizedBox(height: 22),
          // Description + public link (when present).
          if (ch.about.isNotEmpty || (ch.isPublic && ch.handle != null)) ...[
            TgGroup(children: [
              if (ch.about.isNotEmpty) _InfoRow(icon: Icons.info_outline_rounded, label: 'Description', value: ch.about, multiline: true),
              if (ch.about.isNotEmpty && ch.isPublic && ch.handle != null) const TgCellDivider(indent: 52),
              if (ch.isPublic && ch.handle != null)
                _InfoRow(icon: Icons.link_rounded, label: 'Link', value: 'byteboxapp.com/${ch.handle}', accent: true, onTap: _copyLink),
            ]),
            const SizedBox(height: 14),
          ],
          // People + settings (Telegram-style grouped card).
          TgGroup(children: [
            _InfoRow(icon: Icons.people_alt_outlined, label: 'Subscribers', trailing: '${ch.subscribers}', onTap: _openSubscribers),
            if (_isManager) ...[
              // No separators between these: the icon column already gives the
              // card its rhythm, the same reason the chat list dropped them.
              _InfoRow(icon: Icons.shield_outlined, label: 'Administrators', trailing: _adminCount?.toString(), onTap: _openAdmins),
              _InfoRow(icon: Icons.link_rounded, label: 'Invite Links', onTap: _openInvites),
              _InfoRow(icon: Icons.tune_rounded, label: 'Channel Settings', onTap: _openManage),
            ],
          ]),
          if (!_isManager) ...[
            const SizedBox(height: 14),
            TgGroup(children: [
              _InfoRow(icon: Icons.flag_outlined, label: 'Report', destructive: true, onTap: _report),
              if (ch.subscribed) ...[
                const TgCellDivider(indent: 52),
                _InfoRow(icon: Icons.logout_rounded, label: 'Leave Channel', destructive: true, onTap: _leave),
              ],
            ]),
          ],
          const SizedBox(height: 18),
          // Shared content: Media · Files · Links · Music · Polls.
          if (_headers != null)
            SharedMediaTabs(
              load: (t) => ref.read(apiClientProvider).channelShared(ch.id, t),
              fileUrl: (fid) => ref.read(apiClientProvider).channelFileUrl(ch.id, fid),
              posterUrl: (fid) => ref.read(apiClientProvider).channelPosterUrl(ch.id, fid),
              headers: _headers!,
              // The media grid must gate like the post feed, or it's the
              // ad bypass everyone learns within a day.
              gateVideos: true,
            ),
          const SizedBox(height: 28),
        ],
      ),
    );
  }

  Widget _bigAvatar(Channel ch) {
    const size = 92.0;
    if (!ch.hasAvatar) return TgAvatar(label: ch.title.isNotEmpty ? ch.title : '#', size: size);
    return ClipOval(
      child: CachedNetworkImage(
        imageUrl: '${ref.read(apiClientProvider).channelAvatarUrl(ch.id)}?v=${ch.avatarVersion ?? ''}',
        width: size,
        height: size,
        fit: BoxFit.cover,
        errorWidget: (_, _, _) => TgAvatar(label: ch.title, size: size),
      ),
    );
  }
}

class _ActionButton extends StatelessWidget {
  final IconData icon;
  final String label;
  final VoidCallback onTap;
  const _ActionButton({required this.icon, required this.label, required this.onTap});
  @override
  Widget build(BuildContext context) {
    // A white card, like the profile's Message/Mute/Block/Report row. Grey on
    // grey would now be invisible, and grey on white was the wrong way round to
    // begin with.
    return Material(
      color: Tg.cellBg,
      borderRadius: BorderRadius.circular(14),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(14),
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 12),
          child: Column(
            children: [
              Icon(icon, color: Tg.accent, size: 24),
              const SizedBox(height: 6),
              Text(label, style: tgText(13.5, color: Tg.accent, weight: FontWeight.w500, letterSpacing: 0)),
            ],
          ),
        ),
      ),
    );
  }
}

class _InfoRow extends StatelessWidget {
  final IconData icon;
  final String label;
  final String? value;
  final String? trailing;
  final bool accent;
  final bool destructive;
  final bool multiline;
  final VoidCallback? onTap;
  const _InfoRow({
    required this.icon,
    required this.label,
    this.value,
    this.trailing,
    this.accent = false,
    this.destructive = false,
    this.multiline = false,
    this.onTap,
  });
  @override
  Widget build(BuildContext context) {
    final titleColor = destructive ? Tg.destructive : (accent ? Tg.accent : Tg.title);
    final iconColor = destructive ? Tg.destructive : Tg.icon;
    return InkWell(
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 13, 16, 13),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(icon, size: 22, color: iconColor),
            const SizedBox(width: 14),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(label, style: tgText(16, color: titleColor, letterSpacing: 0)),
                  if (value != null) ...[
                    const SizedBox(height: 2),
                    Text(value!, maxLines: multiline ? 6 : 1, overflow: TextOverflow.ellipsis, style: tgText(13.5, color: Tg.subtitle, height: 1.3, letterSpacing: 0)),
                  ],
                ],
              ),
            ),
            if (trailing != null) Text(trailing!, style: tgText(16, color: Tg.accent, letterSpacing: 0)),
          ],
        ),
      ),
    );
  }
}

