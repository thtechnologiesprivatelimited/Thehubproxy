import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../core/session.dart';
import 'channel_create.dart' show TgGroup, TgCellDivider;
import 'tg_theme.dart';

/// Telegram-style Administrators screen: lists the owner + admins, lets the
/// owner promote a subscriber ("Add Administrator") or dismiss an admin.
class AdministratorsScreen extends ConsumerStatefulWidget {
  final Channel channel;
  const AdministratorsScreen({super.key, required this.channel});

  @override
  ConsumerState<AdministratorsScreen> createState() => _AdministratorsScreenState();
}

class _AdministratorsScreenState extends ConsumerState<AdministratorsScreen> {
  List<ChannelMember>? _members;
  bool _loading = true;
  String? _error;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  bool get _amOwner => ref.read(sessionProvider).user?.id == widget.channel.ownerId;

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
          _error = 'Could not load members';
          _loading = false;
        });
      }
    }
  }

  Future<void> _setRole(ChannelMember m, String role) async {
    if (_busy) return;
    setState(() => _busy = true);
    final messenger = ScaffoldMessenger.of(context);
    try {
      await ref.read(apiClientProvider).setChannelMemberRole(widget.channel.id, m.id, role);
      await _load();
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not update administrator')));
    }
    if (mounted) setState(() => _busy = false);
  }

  Future<void> _savePerms(ChannelMember m, ChannelPerms perms) async {
    final messenger = ScaffoldMessenger.of(context);
    try {
      await ref.read(apiClientProvider).setChannelAdminPerms(widget.channel.id, m.id, perms);
      await _load();
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not update permissions')));
    }
  }

  Future<void> _transfer(ChannelMember m) async {
    final messenger = ScaffoldMessenger.of(context);
    final nav = Navigator.of(context);
    final controller = TextEditingController();
    const phrase = 'transfer';
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setLocal) {
          final match = controller.text.trim().toLowerCase() == phrase;
          return AlertDialog(
            backgroundColor: Colors.white,
            title: Text('Transfer ownership?', style: tgText(17, color: Tg.title, weight: FontWeight.w600)),
            content: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('${m.displayName} will become the channel owner and you\'ll be demoted to admin. This can\'t be undone by you.', style: tgText(14.5, color: Tg.subtitle)),
                const SizedBox(height: 12),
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
                child: Text('Transfer', style: tgText(15, color: match ? Tg.destructive : Tg.placeholder, weight: FontWeight.w700)),
              ),
            ],
          );
        },
      ),
    );
    controller.dispose();
    if (ok != true) return;
    try {
      await ref.read(apiClientProvider).transferChannelOwnership(widget.channel.id, m.id);
      messenger.showSnackBar(SnackBar(content: Text('${m.displayName} is now the owner')));
      nav.pop(); // back to channel info; owner-only controls now hidden
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not transfer ownership')));
    }
  }

  /// Owner taps an admin → manage permissions, transfer ownership, or dismiss.
  Future<void> _manageAdmin(ChannelMember m) async {
    var perms = m.perms ?? const ChannelPerms();
    await showModalBottomSheet<void>(
      context: context,
      backgroundColor: Colors.white,
      isScrollControlled: true,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(16))),
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setLocal) => SafeArea(
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 16, 16, 2),
                  child: Text(m.displayName.isEmpty ? 'Admin' : m.displayName, style: tgText(17, color: Tg.title, weight: FontWeight.w600, letterSpacing: 0)),
                ),
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
                  child: Text('WHAT CAN THIS ADMIN DO?', style: tgText(12.5, color: Tg.subtitle, weight: FontWeight.w500, letterSpacing: 0.4)),
                ),
                _permSwitch(ctx, 'Post messages', perms.post, (v) { perms = perms.copyWith(post: v); setLocal(() {}); }),
                _permSwitch(ctx, 'Edit channel info', perms.edit, (v) { perms = perms.copyWith(edit: v); setLocal(() {}); }),
                _permSwitch(ctx, 'Delete posts', perms.delete, (v) { perms = perms.copyWith(delete: v); setLocal(() {}); }),
                _permSwitch(ctx, 'Invite members', perms.invite, (v) { perms = perms.copyWith(invite: v); setLocal(() {}); }),
                _permSwitch(ctx, 'Manage members', perms.members, (v) { perms = perms.copyWith(members: v); setLocal(() {}); }),
                const SizedBox(height: 6),
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  child: SizedBox(
                    width: double.infinity,
                    height: 44,
                    child: FilledButton(
                      style: FilledButton.styleFrom(backgroundColor: Tg.accent, shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10))),
                      onPressed: () { Navigator.pop(ctx); _savePerms(m, perms); },
                      child: Text('Save permissions', style: tgText(15.5, color: Colors.white, weight: FontWeight.w600, letterSpacing: 0)),
                    ),
                  ),
                ),
                const Divider(height: 22, thickness: 0.5, color: Tg.separator),
                ListTile(
                  leading: const Icon(Icons.swap_horiz_rounded, color: Tg.accent),
                  title: Text('Transfer ownership', style: tgText(16, color: Tg.accent, letterSpacing: 0)),
                  onTap: () { Navigator.pop(ctx); _transfer(m); },
                ),
                ListTile(
                  leading: const Icon(Icons.remove_moderator_outlined, color: Tg.destructive),
                  title: Text('Dismiss admin', style: tgText(16, color: Tg.destructive, letterSpacing: 0)),
                  subtitle: Text('${m.displayName} becomes a regular subscriber', style: tgText(13, color: Tg.subtitle, letterSpacing: 0)),
                  onTap: () { Navigator.pop(ctx); _setRole(m, 'subscriber'); },
                ),
                const SizedBox(height: 8),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _permSwitch(BuildContext ctx, String label, bool value, ValueChanged<bool> onChanged) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 2, 8, 2),
        child: Row(
          children: [
            Expanded(child: Text(label, style: tgText(15.5, color: Tg.title, letterSpacing: 0))),
            Switch(value: value, activeThumbColor: Tg.accent, onChanged: onChanged),
          ],
        ),
      );

  Future<void> _addAdmin() async {
    final subs = (_members ?? const <ChannelMember>[]).where((m) => m.role == 'subscriber').toList();
    if (subs.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('No subscribers to promote')));
      return;
    }
    final picked = await showModalBottomSheet<ChannelMember>(
      context: context,
      backgroundColor: Colors.white,
      isScrollControlled: true,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(16))),
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 14, 16, 8),
              child: Text('Add Administrator', style: tgText(17, color: Tg.title, weight: FontWeight.w600, letterSpacing: 0)),
            ),
            Flexible(
              child: ListView(
                shrinkWrap: true,
                children: subs.map((m) => _memberTile(m, onTap: () => Navigator.pop(ctx, m))).toList(),
              ),
            ),
            const SizedBox(height: 8),
          ],
        ),
      ),
    );
    if (picked != null) await _setRole(picked, 'admin');
  }

  @override
  Widget build(BuildContext context) {
    final admins = (_members ?? const <ChannelMember>[]).where((m) => m.isAdmin).toList();
    return Scaffold(
      backgroundColor: Tg.groupedBg,
      appBar: AppBar(
        backgroundColor: Tg.barBg,
        elevation: 0,
        scrolledUnderElevation: 0,
        leading: IconButton(icon: const Icon(Icons.arrow_back, color: Tg.title), onPressed: () => Navigator.of(context).pop()),
        title: Text('Administrators', style: tgText(17, color: Tg.title, weight: FontWeight.w600)),
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator(color: Tg.accent))
          : _error != null
              ? Center(child: Text(_error!, style: tgText(15, color: Tg.subtitle)))
              : ListView(
                  children: [
                    const SizedBox(height: 22),
                    TgGroup(
                      children: [
                        for (var i = 0; i < admins.length; i++) ...[
                          if (i > 0) const TgCellDivider(indent: 68),
                          _adminRow(admins[i]),
                        ],
                      ],
                    ),
                    if (_amOwner) ...[
                      const SizedBox(height: 22),
                      TgGroup(children: [
                        InkWell(
                          onTap: _busy ? null : _addAdmin,
                          child: Padding(
                            padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
                            child: Row(children: [
                              const Icon(Icons.add_moderator_outlined, size: 22, color: Tg.accent),
                              const SizedBox(width: 14),
                              Text('Add Administrator', style: tgText(16, color: Tg.accent, letterSpacing: 0)),
                            ]),
                          ),
                        ),
                      ]),
                    ],
                    Padding(
                      padding: const EdgeInsets.fromLTRB(16, 10, 16, 0),
                      child: Text('You can add administrators to help you manage your channel.', style: tgText(13, color: Tg.groupFooter, letterSpacing: 0)),
                    ),
                  ],
                ),
    );
  }

  Widget _adminRow(ChannelMember m) {
    final canManage = _amOwner && m.role == 'admin';
    return _memberTile(
      m,
      trailing: Text(m.isOwner ? 'Owner' : 'Admin', style: tgText(14, color: Tg.subtitle, letterSpacing: 0)),
      onTap: canManage ? () => _manageAdmin(m) : null,
    );
  }

  Widget _memberTile(ChannelMember m, {Widget? trailing, VoidCallback? onTap}) {
    final subtitle = m.username != null ? '@${m.username}' : (m.isOwner ? 'channel owner' : 'subscriber');
    return InkWell(
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 10, 16, 10),
        child: Row(
          children: [
            TgAvatar(label: m.displayName.isNotEmpty ? m.displayName : '?', size: 42, imageUrl: m.hasAvatar ? ref.read(apiClientProvider).userAvatarUrl(m.id) : null),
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
            if (trailing != null) trailing,
          ],
        ),
      ),
    );
  }
}
