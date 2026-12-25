import 'dart:io';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:share_plus/share_plus.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../core/session.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/glass.dart';
import 'realtime.dart';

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
  int _photoVersion = 0;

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
    try {
      final url = await ref.read(apiClientProvider).createGroupInvite(_convId);
      await Share.share(url, subject: 'Join ${widget.conversation.title ?? 'our group'} on ByteBox');
    } catch (_) {
      _toast('Could not create invite link');
    }
  }

  Future<void> _addMember() async {
    final controller = TextEditingController();
    final q = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: AppColors.surface,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.card)),
        title: Text('Add member', style: AppText.title()),
        content: TextField(
          controller: controller,
          autofocus: true,
          decoration: InputDecoration(hintText: 'Email or referral code', hintStyle: AppText.body(color: AppColors.textTertiary)),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: Text('Cancel', style: AppText.body(color: AppColors.textSecondary))),
          TextButton(onPressed: () => Navigator.pop(ctx, controller.text.trim()), child: Text('Add', style: AppText.body(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700))),
        ],
      ),
    );
    if (q == null || q.isEmpty) return;
    try {
      final user = await ref.read(apiClientProvider).lookupUser(q);
      await ref.read(apiClientProvider).addGroupMember(_convId, user.id);
      _toast('Added ${user.name}');
      await _refresh();
    } catch (e) {
      // Surfaces "This group is full — …" and other server-side reasons.
      _toast(apiErrorMessage(e, fallback: 'Could not add that user'));
    }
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
                leading: const Icon(Icons.person_remove_outlined, color: AppColors.danger),
                title: Text('Remove from group', style: AppText.body(color: AppColors.danger)),
                onTap: () => Navigator.pop(ctx, 'remove'),
              ),
            ],
            ListTile(
              leading: const Icon(Icons.block_rounded, color: AppColors.danger),
              title: Text('Block ${m.name}', style: AppText.body(color: AppColors.danger)),
              onTap: () => Navigator.pop(ctx, 'block'),
            ),
            ListTile(
              leading: const Icon(Icons.flag_outlined, color: AppColors.danger),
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
    return AuroraScaffold(
      appBar: AppBar(title: Text(widget.conversation.title ?? 'Group', style: AppText.title())),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 40),
        children: [
          Center(
            child: GestureDetector(
              onTap: _amAdmin ? _setPhoto : null,
              child: Stack(
                alignment: Alignment.bottomRight,
                children: [
                  CircleAvatar(
                    radius: 40,
                    backgroundColor: AppColors.primary.withValues(alpha: 0.15),
                    backgroundImage: _hasAvatar
                        ? CachedNetworkImageProvider('${ref.read(apiClientProvider).groupAvatarUrl(_convId)}?v=$_photoVersion')
                        : null,
                    child: _hasAvatar
                        ? null
                        : Text(
                            (widget.conversation.title?.isNotEmpty ?? false) ? widget.conversation.title![0].toUpperCase() : 'G',
                            style: AppText.h1(color: AppColors.primary),
                          ),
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
          const SizedBox(height: 8),
          Center(child: Text(widget.conversation.title ?? 'Group', style: AppText.h2())),
          const SizedBox(height: 18),
          SolidCard(
            onTap: _inviteLink,
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
            child: Row(children: [
              const Icon(Icons.link_rounded, color: AppColors.primary),
              const SizedBox(width: 14),
              Expanded(child: Text('Share invite link', style: AppText.body(color: AppColors.primary).copyWith(fontWeight: FontWeight.w600))),
              const Icon(Icons.chevron_right_rounded, color: AppColors.textTertiary),
            ]),
          ),
          const SizedBox(height: 18),
          Row(
            children: [
              SectionEyebrow('${_members.length} members'),
              const Spacer(),
              if (_amAdmin)
                TextButton.icon(
                  onPressed: _addMember,
                  icon: const Icon(Icons.person_add_alt_1_rounded, size: 18, color: AppColors.primary),
                  label: Text('Add', style: AppText.body(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700)),
                ),
            ],
          ),
          const SizedBox(height: 6),
          for (final m in _members)
            SolidCard(
              onTap: () => _memberMenu(m),
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
              child: Row(children: [
                CircleAvatar(radius: 18, backgroundColor: AppColors.primary.withValues(alpha: 0.15), child: Text(m.name.isNotEmpty ? m.name[0].toUpperCase() : '?', style: AppText.body(color: AppColors.primary))),
                const SizedBox(width: 12),
                Expanded(child: Text(m.id == _myId ? '${m.name} (You)' : m.name, style: AppText.body())),
                if (m.role != 'member')
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                    decoration: BoxDecoration(color: AppColors.bannerTint, borderRadius: BorderRadius.circular(8)),
                    child: Text(m.role, style: AppText.caption(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700)),
                  ),
              ]),
            ),
          const SizedBox(height: 8),
          const SizedBox(height: 14),
          // The owner can't simply leave (the group needs an owner) — for them
          // the exit is deleting the group; everyone else just leaves.
          SolidCard(
            onTap: _amOwner ? _deleteGroup : _leave,
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
            child: Row(children: [
              Icon(_amOwner ? Icons.delete_forever_rounded : Icons.logout_rounded, color: AppColors.danger),
              const SizedBox(width: 14),
              Text(_amOwner ? 'Delete group' : 'Leave group', style: AppText.body(color: AppColors.danger).copyWith(fontWeight: FontWeight.w700)),
            ]),
          ),
        ],
      ),
    );
  }
}
