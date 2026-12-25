import 'dart:io';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:qr_flutter/qr_flutter.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../core/session.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/glass.dart';
import 'add_members_screen.dart';
import 'realtime.dart';
import 'share_sheet.dart';
import '../stories/stories_bar.dart' show addStory;
import 'shared_media_tabs.dart';

/// Group management: members + roles, add/remove, invite link, leave.
class GroupInfoScreen extends ConsumerStatefulWidget {
  final Conversation conversation;
  const GroupInfoScreen({super.key, required this.conversation});

  @override
  ConsumerState<GroupInfoScreen> createState() => _GroupInfoScreenState();
}

class _GroupInfoScreenState extends ConsumerState<GroupInfoScreen> {
  late List<ChatMember> _members = List.of(widget.conversation.members);
  late bool _hasAvatar = widget.conversation.hasAvatar;
  late bool _muted = widget.conversation.muted;
  int _photoVersion = 0;
  String? _inviteUrl; // fetched once for the invite card + QR
  Map<String, String>? _headers; // auth headers for the shared-media tabs

  @override
  void initState() {
    super.initState();
    ref.read(apiClientProvider).authHeaders().then((h) {
      if (mounted) setState(() => _headers = h);
    });
  }

  /// Creates the invite link once and caches it for the card/QR/share actions.
  Future<String?> _ensureInvite() async {
    if (_inviteUrl != null) return _inviteUrl;
    try {
      final url = await ref.read(apiClientProvider).createGroupInvite(_convId);
      if (mounted) setState(() => _inviteUrl = url);
      return url;
    } catch (_) {
      _toast('Could not create invite link');
      return null;
    }
  }

  Future<void> _showQr() async {
    final url = await _ensureInvite();
    if (url == null || !mounted) return;
    showDialog(
      context: context,
      builder: (_) => Dialog(
        backgroundColor: Colors.white,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
        child: Padding(
          padding: const EdgeInsets.all(20),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Text(widget.conversation.title ?? 'Group', style: AppText.title()),
            const SizedBox(height: 14),
            QrImageView(data: url, size: 220),
            const SizedBox(height: 12),
            Text(url, textAlign: TextAlign.center, style: AppText.caption(color: AppColors.textSecondary)),
          ]),
        ),
      ),
    );
  }

  Future<void> _toggleMute() async {
    final want = !_muted;
    setState(() => _muted = want);
    try {
      await ref.read(apiClientProvider).muteConversation(_convId, want);
      ref.invalidate(conversationsProvider);
    } catch (_) {
      if (mounted) setState(() => _muted = !want);
      _toast('Could not update notifications');
    }
  }

  String get _convId => widget.conversation.id;
  String get _myId => ref.read(sessionProvider).user?.id ?? '';
  bool get _amAdmin {
    final me = _members.where((m) => m.id == _myId);
    return me.isNotEmpty && (me.first.role == 'owner' || me.first.role == 'admin');
  }

  bool get _amOwner {
    final me = _members.where((m) => m.id == _myId);
    return me.isNotEmpty && me.first.role == 'owner';
  }

  void _toast(String m) => ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(m)));

  Future<void> _refresh() async {
    final list = await ref.read(apiClientProvider).listConversations();
    final c = list.where((x) => x.id == _convId);
    if (c.isNotEmpty && mounted) setState(() => _members = List.of(c.first.members));
    ref.invalidate(conversationsProvider);
  }

  Future<void> _setPhoto() async {
    if (!_amAdmin) return;
    final res = await FilePicker.platform.pickFiles(type: FileType.image);
    final path = res?.files.single.path;
    if (path == null) return;
    try {
      await ref.read(apiClientProvider).uploadGroupAvatar(_convId, File(path));
      if (mounted) {
        setState(() {
          _hasAvatar = true;
          _photoVersion++;
        });
      }
      ref.invalidate(conversationsProvider);
    } catch (_) {
      _toast('Could not upload photo');
    }
  }

  Future<void> _inviteLink() async {
    final url = await _ensureInvite();
    if (url == null || !mounted) return;
    await showShareSheet(context, text: url, subject: 'Join ${widget.conversation.title ?? 'our group'} on ByteBox');
  }

  Future<void> _copyInvite() async {
    final url = await _ensureInvite();
    if (url == null) return;
    await Clipboard.setData(ClipboardData(text: url));
    _toast('Invite link copied');
  }

  Future<void> _addMember() async {
    // Telegram-style multi-select picker: in-app contacts + phone-book matches +
    // global search. Returns the chosen user ids; we add each as a member (the
    // owner/admins can then promote anyone via the member menu).
    final ids = await Navigator.of(context).push<List<String>>(
      MaterialPageRoute(
        builder: (_) => AddMembersScreen(
          title: 'Add Members',
          hint: 'Add people to ${widget.conversation.title ?? 'the group'}',
          excludeIds: _members.map((m) => m.id).toSet(),
        ),
      ),
    );
    if (ids == null || ids.isEmpty || !mounted) return;
    final api = ref.read(apiClientProvider);
    var added = 0;
    String? failMsg;
    for (final id in ids) {
      try {
        await api.addGroupMember(_convId, id);
        added++;
      } catch (e) {
        // Surfaces "This group is full — …" and other server-side reasons;
        // keep going so one bad id doesn't drop the rest.
        failMsg = apiErrorMessage(e, fallback: 'Some members could not be added');
      }
    }
    if (added > 0) {
      _toast('Added $added member${added == 1 ? '' : 's'}');
    } else if (failMsg != null) {
      _toast(failMsg);
    }
    await _refresh();
  }

  Future<void> _memberMenu(ChatMember m) async {
    if (m.id == _myId) return; // no actions on yourself
    // Admins get role/remove controls on non-owners; anyone can block or report
    // a fellow member (trust & safety).
    final canAdmin = _amAdmin && m.role != 'owner';
    final action = await showModalBottomSheet<String>(
      context: context,
      backgroundColor: AppColors.surface,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(16))),
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (canAdmin) ...[
              ListTile(
                leading: Icon(m.role == 'admin' ? Icons.remove_moderator_outlined : Icons.shield_outlined, color: AppColors.primary),
                title: Text(m.role == 'admin' ? 'Demote to member' : 'Make admin', style: AppText.body()),
                onTap: () => Navigator.pop(ctx, 'role'),
              ),
              ListTile(
                leading: Icon(Icons.person_remove_outlined, color: AppColors.danger),
                title: Text('Remove from group', style: AppText.body(color: AppColors.danger)),
                onTap: () => Navigator.pop(ctx, 'remove'),
              ),
            ],
            ListTile(
              leading: Icon(Icons.block_rounded, color: AppColors.danger),
              title: Text('Block ${m.name}', style: AppText.body(color: AppColors.danger)),
              onTap: () => Navigator.pop(ctx, 'block'),
            ),
            ListTile(
              leading: Icon(Icons.flag_outlined, color: AppColors.danger),
              title: Text('Report ${m.name}', style: AppText.body(color: AppColors.danger)),
              onTap: () => Navigator.pop(ctx, 'report'),
            ),
          ],
        ),
      ),
    );
    if (action == null) return;
    final api = ref.read(apiClientProvider);
    try {
      switch (action) {
        case 'role':
          await api.setGroupMemberRole(_convId, m.id, m.role == 'admin' ? 'member' : 'admin');
          await _refresh();
        case 'remove':
          await api.removeGroupMember(_convId, m.id);
          await _refresh();
        case 'block':
          await api.blockUser(m.id);
          _toast('${m.name} blocked');
        case 'report':
          await api.reportUser(userId: m.id, reason: 'abuse', details: 'Reported from group ${widget.conversation.title ?? ''}');
          _toast('Report sent. Thanks for keeping ByteBox safe.');
      }
    } catch (_) {
      _toast('Could not complete that action');
    }
  }

  Future<void> _leave() async {
    try {
      await ref.read(apiClientProvider).removeGroupMember(_convId, _myId);
      ref.invalidate(conversationsProvider);
      if (mounted) Navigator.of(context).popUntil((r) => r.isFirst);
    } catch (_) {
      _toast('Could not leave group');
    }
  }

  Future<void> _deleteGroup() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: AppColors.surface,
        title: Text('Delete group?', style: AppText.title()),
        content: Text('This deletes the group and its messages for everyone. This cannot be undone.', style: AppText.body(color: AppColors.textSecondary)),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text('Cancel', style: AppText.body(color: AppColors.textSecondary))),
          TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text('Delete', style: AppText.body(color: AppColors.danger).copyWith(fontWeight: FontWeight.w700))),
        ],
      ),
    );
    if (ok != true) return;
    try {
      await ref.read(apiClientProvider).deleteConversation(_convId);
      ref.invalidate(conversationsProvider);
      if (mounted) Navigator.of(context).popUntil((r) => r.isFirst);
    } catch (_) {
      _toast('Could not delete group');
    }
  }

  @override
  Widget build(BuildContext context) {
    final title = widget.conversation.title ?? 'Group';
    return AuroraScaffold(
      appBar: AppBar(),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 0, 16, 40),
        children: [
          // Header: big avatar + title + member count.
          Center(
            child: GestureDetector(
              onTap: _amAdmin ? _setPhoto : null,
              child: Stack(
                alignment: Alignment.bottomRight,
                children: [
                  CircleAvatar(
                    radius: 48,
                    backgroundColor: AppColors.primary.withValues(alpha: 0.15),
                    backgroundImage: _hasAvatar
                        ? CachedNetworkImageProvider('${ref.read(apiClientProvider).groupAvatarUrl(_convId)}?v=$_photoVersion')
                        : null,
                    child: _hasAvatar ? null : Text(title.isNotEmpty ? title[0].toUpperCase() : 'G', style: AppText.display(color: AppColors.primary)),
                  ),
                  if (_amAdmin)
                    Container(
                      padding: const EdgeInsets.all(5),
                      decoration: BoxDecoration(color: AppColors.primary, shape: BoxShape.circle, border: Border.all(color: AppColors.canvas, width: 2)),
                      child: const Icon(Icons.camera_alt_rounded, size: 14, color: Colors.white),
                    ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 12),
          Center(child: Text(title, textAlign: TextAlign.center, style: AppText.h2())),
          const SizedBox(height: 2),
          Center(child: Text('${_members.length} member${_members.length == 1 ? '' : 's'}', style: AppText.body(color: AppColors.textSecondary))),
          const SizedBox(height: 18),
          // Action pills: Message · Story · Mute · Leave (Telegram profile row).
          Row(children: [
            Expanded(child: _Pill(icon: Icons.chat_bubble_outline_rounded, label: 'Message', onTap: () => Navigator.of(context).pop())),
            const SizedBox(width: 10),
            // Any member may post; the story stays inside the group, so there is
            // no audience to choose and addStory does not ask.
            Expanded(child: _Pill(icon: Icons.add_circle_outline_rounded, label: 'Story', onTap: () => addStory(context, ref, conversationId: _convId))),
            const SizedBox(width: 10),
            Expanded(child: _Pill(icon: _muted ? Icons.notifications_off_outlined : Icons.notifications_outlined, label: _muted ? 'Unmute' : 'Mute', onTap: _toggleMute)),
            const SizedBox(width: 10),
            Expanded(
                child: _Pill(
              icon: _amOwner ? Icons.delete_outline_rounded : Icons.logout_rounded,
              label: _amOwner ? 'Delete' : 'Leave',
              onTap: _amOwner ? _deleteGroup : _leave,
            )),
          ]),
          const SizedBox(height: 18),
          // Invite link card with a QR shortcut (Telegram-style).
          SolidCard(
            onTap: _inviteLink,
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
            child: Row(children: [
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text('Invite Link', style: AppText.body(color: AppColors.primary).copyWith(fontWeight: FontWeight.w600)),
                  const SizedBox(height: 2),
                  Text(_inviteUrl ?? 'Tap to share', maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.caption(color: AppColors.textSecondary)),
                ]),
              ),
              IconButton(tooltip: 'Copy', onPressed: _copyInvite, icon: Icon(Icons.copy_rounded, size: 20, color: AppColors.textTertiary)),
              IconButton(tooltip: 'QR code', onPressed: _showQr, icon: Icon(Icons.qr_code_rounded, color: AppColors.primary)),
            ]),
          ),
          const SizedBox(height: 14),
          // Add members + member rows in one grouped card.
          if (_amAdmin)
            SolidCard(
              onTap: _addMember,
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
              child: Row(children: [
                Icon(Icons.person_add_alt_1_rounded, color: AppColors.primary),
                const SizedBox(width: 14),
                Text('Add Members', style: AppText.body(color: AppColors.primary).copyWith(fontWeight: FontWeight.w600)),
              ]),
            ),
          if (_amAdmin) const SizedBox(height: 14),
          SectionEyebrow('${_members.length} member${_members.length == 1 ? '' : 's'}'),
          const SizedBox(height: 6),
          for (final m in _members)
            SolidCard(
              onTap: () => _memberMenu(m),
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
              child: Row(children: [
                CircleAvatar(
                  radius: 18,
                  backgroundColor: AppColors.primary.withValues(alpha: 0.15),
                  backgroundImage: (m.avatarUrl?.isNotEmpty ?? false) ? CachedNetworkImageProvider(m.avatarUrl!) : null,
                  child: (m.avatarUrl?.isNotEmpty ?? false) ? null : Text(m.name.isNotEmpty ? m.name[0].toUpperCase() : '?', style: AppText.body(color: AppColors.primary)),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(m.id == _myId ? '${m.name} (You)' : m.name,
                          maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.body()),
                      if (m.handle != null)
                        Text(m.handle!,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: AppText.caption(color: AppColors.textTertiary)),
                    ],
                  ),
                ),
                if (m.role != 'member')
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                    decoration: BoxDecoration(color: AppColors.bannerTint, borderRadius: BorderRadius.circular(8)),
                    child: Text(m.role, style: AppText.caption(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700)),
                  ),
              ]),
            ),
          const SizedBox(height: 12),
          // Shared content: Media · Files · Links · Music · Polls.
          if (_headers != null)
            SharedMediaTabs(
              load: (t) => ref.read(apiClientProvider).conversationShared(_convId, t),
              fileUrl: (fid) => ref.read(apiClientProvider).conversationFileUrl(_convId, fid),
              posterUrl: (fid) => ref.read(apiClientProvider).conversationPosterUrl(_convId, fid),
              headers: _headers!,
            ),
        ],
      ),
    );
  }
}

/// One Telegram-style action pill (icon over label) for the profile header row.
class _Pill extends StatelessWidget {
  final IconData icon;
  final String label;
  final VoidCallback onTap;
  const _Pill({required this.icon, required this.label, required this.onTap});
  @override
  Widget build(BuildContext context) {
    return Material(
      color: AppColors.surface,
      borderRadius: BorderRadius.circular(12),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(12),
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 12),
          child: Column(children: [
            Icon(icon, color: AppColors.primary, size: 24),
            const SizedBox(height: 6),
            Text(label, style: AppText.caption(color: AppColors.primary).copyWith(fontWeight: FontWeight.w600)),
          ]),
        ),
      ),
    );
  }
}
