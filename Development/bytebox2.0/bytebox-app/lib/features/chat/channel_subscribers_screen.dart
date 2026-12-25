import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import 'add_members_screen.dart';
import 'tg_theme.dart';

/// Telegram-style Subscribers list: every channel member with their role.
class SubscribersScreen extends ConsumerStatefulWidget {
  final Channel channel;
  const SubscribersScreen({super.key, required this.channel});

  @override
  ConsumerState<SubscribersScreen> createState() => _SubscribersScreenState();
}

class _SubscribersScreenState extends ConsumerState<SubscribersScreen> {
  List<ChannelMember>? _members;
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final m = await ref.read(apiClientProvider).listChannelMembers(widget.channel.id);
      if (mounted) {
        setState(() {
          _members = m;
          _loading = false;
        });
      }
    } catch (_) {
      if (mounted) {
        setState(() {
          _error = 'Could not load subscribers';
          _loading = false;
        });
      }
    }
  }

  // Only the owner can promote/demote admins; admins can still remove/ban.
  bool get _isOwner => widget.channel.myRole == 'owner';
  bool get _canModerate => _isOwner || widget.channel.myRole == 'admin';

  // Add subscribers directly (owner/admins) — Telegram-style picker sourcing
  // in-app contacts + phone-book matches + global search.
  Future<void> _addMembers() async {
    final existing = (_members ?? const <ChannelMember>[]).map((m) => m.id).toSet();
    final ids = await Navigator.of(context).push<List<String>>(
      MaterialPageRoute(
        builder: (_) => AddMembersScreen(
          title: 'Add Members',
          hint: 'Add people to this channel',
          excludeIds: existing,
        ),
      ),
    );
    if (ids == null || ids.isEmpty || !mounted) return;
    final messenger = ScaffoldMessenger.of(context);
    try {
      final n = await ref.read(apiClientProvider).addChannelMembers(widget.channel.id, ids);
      await _load();
      if (mounted) messenger.showSnackBar(SnackBar(content: Text('Added $n member${n == 1 ? '' : 's'}')));
    } catch (e) {
      if (mounted) messenger.showSnackBar(SnackBar(content: Text(apiErrorMessage(e, fallback: 'Could not add members'))));
    }
  }

  // The subscriber action sheet: Promote/Demote (owner) · Remove · Ban.
  Future<void> _memberActions(ChannelMember m) async {
    final isAdmin = m.role == 'admin';
    final action = await showModalBottomSheet<String>(
      context: context,
      backgroundColor: Colors.white,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(16))),
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const SizedBox(height: 8),
            if (_isOwner)
              ListTile(
                leading: Icon(isAdmin ? Icons.remove_moderator_outlined : Icons.add_moderator_outlined, color: Tg.accent),
                title: Text(isAdmin ? 'Dismiss admin' : 'Promote to admin', style: tgText(16, color: Tg.title, letterSpacing: 0)),
                onTap: () => Navigator.pop(ctx, isAdmin ? 'demote' : 'promote'),
              ),
            ListTile(
              leading: const Icon(Icons.person_remove_outlined, color: Tg.title),
              title: Text('Remove from channel', style: tgText(16, color: Tg.title, letterSpacing: 0)),
              subtitle: Text('${m.displayName} is removed but can rejoin', style: tgText(13, color: Tg.subtitle, letterSpacing: 0)),
              onTap: () => Navigator.pop(ctx, 'remove'),
            ),
            ListTile(
              leading: const Icon(Icons.block_rounded, color: Tg.destructive),
              title: Text('Ban from channel', style: tgText(16, color: Tg.destructive, letterSpacing: 0)),
              subtitle: Text('${m.displayName} is removed and can\'t rejoin', style: tgText(13, color: Tg.subtitle, letterSpacing: 0)),
              onTap: () => Navigator.pop(ctx, 'ban'),
            ),
          ],
        ),
      ),
    );
    if (action == null || !mounted) return;
    final messenger = ScaffoldMessenger.of(context);
    final api = ref.read(apiClientProvider);
    try {
      switch (action) {
        case 'promote':
          await api.setChannelMemberRole(widget.channel.id, m.id, 'admin');
          if (mounted) setState(() => _members = _members?.map((x) => x.id == m.id ? x.copyWith(role: 'admin') : x).toList());
          messenger.showSnackBar(SnackBar(content: Text('${m.displayName} is now an admin')));
        case 'demote':
          await api.setChannelMemberRole(widget.channel.id, m.id, 'subscriber');
          if (mounted) setState(() => _members = _members?.map((x) => x.id == m.id ? x.copyWith(role: 'subscriber') : x).toList());
          messenger.showSnackBar(SnackBar(content: Text('${m.displayName} is no longer an admin')));
        case 'remove':
          await api.removeChannelMember(widget.channel.id, m.id);
          if (mounted) setState(() => _members = _members?.where((x) => x.id != m.id).toList());
          messenger.showSnackBar(SnackBar(content: Text('${m.displayName} removed')));
        case 'ban':
          await api.banChannelMember(widget.channel.id, m.id);
          if (mounted) setState(() => _members = _members?.where((x) => x.id != m.id).toList());
          messenger.showSnackBar(SnackBar(content: Text('${m.displayName} banned')));
      }
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not update member')));
    }
  }

  @override
  Widget build(BuildContext context) {
    final members = _members ?? const <ChannelMember>[];
    return Scaffold(
      backgroundColor: Tg.groupedBg,
      appBar: AppBar(
        backgroundColor: Tg.barBg,
        elevation: 0,
        scrolledUnderElevation: 0,
        leading: IconButton(icon: const Icon(Icons.arrow_back, color: Tg.title), onPressed: () => Navigator.of(context).pop()),
        title: Text('Subscribers', style: tgText(17, color: Tg.title, weight: FontWeight.w600)),
        actions: [
          if (_canModerate && !_loading)
            IconButton(
              icon: const Icon(Icons.person_add_alt_1_rounded, color: Tg.accent),
              tooltip: 'Add members',
              onPressed: _addMembers,
            ),
        ],
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator(color: Tg.accent))
          : _error != null
              ? Center(child: Text(_error!, style: tgText(15, color: Tg.subtitle)))
              : ListView.separated(
                  itemCount: members.length,
                  separatorBuilder: (_, _) => const Divider(height: 0.5, thickness: 0.5, indent: 70, color: Tg.separator),
                  itemBuilder: (_, i) => _memberTile(members[i]),
                ),
    );
  }

  Widget _memberTile(ChannelMember m) {
    final role = m.isOwner ? 'Owner' : (m.role == 'admin' ? 'Admin' : null);
    final subtitle = m.username != null ? '@${m.username}' : (m.isOwner ? 'channel owner' : 'subscriber');
    // Admins/owner can moderate any non-owner (tap the ⋮ or long-press the row).
    final canManage = _canModerate && !m.isOwner;
    return InkWell(
      onLongPress: canManage ? () => _memberActions(m) : null,
      child: Container(
        color: Tg.cellBg,
        padding: const EdgeInsets.fromLTRB(16, 11, 16, 11),
        child: Row(
          children: [
            TgAvatar(label: m.displayName.isNotEmpty ? m.displayName : '?', size: 44, imageUrl: m.hasAvatar ? ref.read(apiClientProvider).userAvatarUrl(m.id) : null),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(m.displayName.isEmpty ? 'User' : m.displayName, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(16, color: Tg.title, letterSpacing: 0)),
                  const SizedBox(height: 1),
                  Text(subtitle, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(13, color: Tg.subtitle, letterSpacing: 0)),
                ],
              ),
            ),
            if (role != null) ...[
              Text(role, style: tgText(14, color: Tg.subtitle, letterSpacing: 0)),
              // Owner can still promote/demote/remove an admin.
              if (canManage) _menuButton(m),
            ] else if (canManage)
              _menuButton(m),
          ],
        ),
      ),
    );
  }

  Widget _menuButton(ChannelMember m) => IconButton(
        icon: const Icon(Icons.more_vert_rounded, color: Tg.subtitle, size: 20),
        visualDensity: VisualDensity.compact,
        onPressed: () => _memberActions(m),
      );
}
