import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/glass.dart';
import '../files/file_actions.dart' show openFile;

/// Telegram-style user profile, opened by tapping the peer in a 1:1 chat.
/// Shows avatar, name, username, last-seen, quick actions (Message / Mute / Block
/// / Report), phone, bio, groups in common, and shared media/files.
class UserProfileScreen extends ConsumerStatefulWidget {
  final String userId;

  /// The 1:1 conversation this profile was opened from (drives Message/Mute +
  /// the shared-media tab). Null when opened outside a chat.
  final Conversation? conversation;
  const UserProfileScreen({super.key, required this.userId, this.conversation});

  @override
  ConsumerState<UserProfileScreen> createState() => _UserProfileScreenState();
}

class _UserProfileScreenState extends ConsumerState<UserProfileScreen> {
  PublicUser? _profile;
  bool _loading = true;
  bool _online = false;
  DateTime? _lastSeen;
  List<FileItem> _media = const [];
  List<({String id, String title, int memberCount})> _groups = const [];
  late bool _muted = widget.conversation?.muted ?? false;
  bool _blocked = false;
  bool _showFiles = false; // Media (false) vs Files (true)
  Map<String, String>? _headers;

  String? get _convId => widget.conversation?.id;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final api = ref.read(apiClientProvider);
    try {
      _headers = await api.authHeaders();
      final p = await api.getUserProfile(widget.userId);
      final pres = await api.userPresence(widget.userId);
      List<FileItem> media = const [];
      List<({String id, String title, int memberCount})> groups = const [];
      if (_convId != null) {
        try {
          media = await api.conversationMedia(_convId!);
        } catch (_) {/* keep empty */}
      }
      try {
        groups = await api.mutualGroups(widget.userId);
      } catch (_) {/* keep empty */}
      if (!mounted) return;
      setState(() {
        _profile = p;
        _blocked = p.relation == 'blocked';
        _online = pres.online;
        _lastSeen = pres.lastSeen;
        _media = media;
        _groups = groups;
        _loading = false;
      });
    } catch (_) {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _toggleMute() async {
    final cid = _convId;
    if (cid == null) return;
    final want = !_muted;
    setState(() => _muted = want);
    try {
      await ref.read(apiClientProvider).muteConversation(cid, want);
    } catch (_) {
      if (mounted) setState(() => _muted = !want);
    }
  }

  Future<void> _toggleBlock() async {
    final messenger = ScaffoldMessenger.of(context);
    final want = !_blocked;
    setState(() => _blocked = want);
    try {
      final api = ref.read(apiClientProvider);
      want ? await api.blockUser(widget.userId) : await api.unblockUser(widget.userId);
      messenger.showSnackBar(SnackBar(content: Text(want ? 'User blocked' : 'User unblocked')));
    } catch (_) {
      if (mounted) setState(() => _blocked = !want);
      messenger.showSnackBar(const SnackBar(content: Text('Could not update')));
    }
  }

  Future<void> _addContact() async {
    final messenger = ScaffoldMessenger.of(context);
    try {
      await ref.read(apiClientProvider).addContact(widget.userId);
      await _load();
      messenger.showSnackBar(const SnackBar(content: Text('Added to contacts')));
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not add contact')));
    }
  }

  Future<void> _removeContact() async {
    final messenger = ScaffoldMessenger.of(context);
    try {
      await ref.read(apiClientProvider).removeContact(widget.userId);
      await _load();
      messenger.showSnackBar(const SnackBar(content: Text('Removed from contacts')));
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not remove contact')));
    }
  }

  // Telegram-style local rename: the alias is only visible to me.
  Future<void> _editContactName() async {
    final ctrl = TextEditingController(text: _profile?.name ?? '');
    final name = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: AppColors.surface,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.card)),
        title: Text('Edit name', style: AppText.title()),
        content: TextField(
          controller: ctrl,
          autofocus: true,
          style: AppText.body(),
          decoration: const InputDecoration(hintText: 'Name for this contact'),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: Text('Cancel', style: AppText.body(color: AppColors.textSecondary))),
          TextButton(
            onPressed: () => Navigator.pop(ctx, ctrl.text.trim()),
            child: Text('Save', style: AppText.body(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700)),
          ),
        ],
      ),
    );
    if (name == null || name.isEmpty || !mounted) return;
    final messenger = ScaffoldMessenger.of(context);
    try {
      // Upserting the contact with a new alias renames it, for me only.
      await ref.read(apiClientProvider).addContact(widget.userId, alias: name);
      await _load();
      messenger.showSnackBar(const SnackBar(content: Text('Name updated')));
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not update name')));
    }
  }

  Future<void> _report() async {
    final messenger = ScaffoldMessenger.of(context);
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: AppColors.surface,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.card)),
        title: Text('Report user?', style: AppText.title()),
        content: Text('Report ${_profile?.name ?? 'this user'} for abuse or spam. Our team will review.', style: AppText.body(color: AppColors.textSecondary)),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text('Cancel', style: AppText.body(color: AppColors.textSecondary))),
          TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text('Report', style: AppText.body(color: AppColors.danger).copyWith(fontWeight: FontWeight.w700))),
        ],
      ),
    );
    if (ok != true) return;
    try {
      await ref.read(apiClientProvider).reportUser(userId: widget.userId, reason: 'abuse');
      messenger.showSnackBar(const SnackBar(content: Text('Report sent. Thanks for keeping ByteBox safe.')));
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not send report')));
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = _profile;
    return AuroraScaffold(
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        elevation: 0,
        scrolledUnderElevation: 0,
        actions: [
          PopupMenuButton<String>(
            icon: Icon(Icons.more_vert_rounded, color: AppColors.textPrimary),
            color: AppColors.surface,
            onSelected: (v) {
              switch (v) {
                case 'block':
                  _toggleBlock();
                case 'report':
                  _report();
                case 'add':
                  _addContact();
                case 'edit':
                  _editContactName();
                case 'remove':
                  _removeContact();
              }
            },
            itemBuilder: (_) => [
              if (p != null && p.relation != 'self') ...[
                if (p.relation == 'contact') ...[
                  const PopupMenuItem(value: 'edit', child: Text('Edit name')),
                  const PopupMenuItem(value: 'remove', child: Text('Remove from contacts')),
                ] else
                  const PopupMenuItem(value: 'add', child: Text('Add to contacts')),
              ],
              PopupMenuItem(value: 'block', child: Text(_blocked ? 'Unblock user' : 'Block user')),
              const PopupMenuItem(value: 'report', child: Text('Report user')),
            ],
          ),
        ],
      ),
      body: _loading
          ? Center(child: CircularProgressIndicator(color: AppColors.primary))
          : p == null
              ? Center(child: Text('Could not load profile', style: AppText.body(color: AppColors.textSecondary)))
              : ListView(
                  padding: const EdgeInsets.fromLTRB(16, 0, 16, 40),
                  children: [
                    _header(p),
                    const SizedBox(height: 20),
                    _actions(),
                    const SizedBox(height: 18),
                    if (p.phone != null && p.phone!.isNotEmpty) _infoCard(Icons.phone_rounded, p.phone!, 'Mobile'),
                    if (p.username != null && p.username!.isNotEmpty) _infoCard(Icons.alternate_email_rounded, '@${p.username}', 'Username'),
                    if (p.bio != null && p.bio!.isNotEmpty) _infoCard(Icons.info_outline_rounded, p.bio!, 'About'),
                    if (_groups.isNotEmpty) ...[
                      const SizedBox(height: 20),
                      SectionEyebrow('${_groups.length} group${_groups.length == 1 ? '' : 's'} in common'),
                      const SizedBox(height: 8),
                      for (final g in _groups) _groupRow(g),
                    ],
                    if (_convId != null) ...[
                      const SizedBox(height: 20),
                      _mediaTabs(),
                      const SizedBox(height: 10),
                      _showFiles ? _filesList() : _mediaGrid(),
                    ],
                  ],
                ),
    );
  }

  Widget _header(PublicUser p) {
    final hasAvatar = p.avatarUrl != null && p.avatarUrl!.isNotEmpty;
    return Column(
      children: [
        Container(
          width: 104,
          height: 104,
          clipBehavior: Clip.antiAlias,
          alignment: Alignment.center,
          decoration: BoxDecoration(shape: BoxShape.circle, gradient: AppGradients.button),
          child: hasAvatar
              ? CachedNetworkImage(
                  imageUrl: p.avatarUrl!,
                  width: 104,
                  height: 104,
                  fit: BoxFit.cover,
                  errorWidget: (_, _, _) => Text(p.initial, style: AppText.number(40, weight: FontWeight.w700, color: AppColors.textOnAccent)),
                )
              : Text(p.initial, style: AppText.number(40, weight: FontWeight.w700, color: AppColors.textOnAccent)),
        ),
        const SizedBox(height: 12),
        Text(p.name.isNotEmpty ? p.name : 'ByteBox User', style: AppText.h2(), textAlign: TextAlign.center),
        const SizedBox(height: 4),
        Text(
          _statusLine(),
          style: AppText.body(color: _online ? AppColors.primary : AppColors.textSecondary),
          textAlign: TextAlign.center,
        ),
      ],
    );
  }

  String _statusLine() {
    if (_online) return 'online';
    if (_lastSeen != null) return 'last seen ${_friendly(_lastSeen!)}';
    return 'last seen recently';
  }

  String _friendly(DateTime t) {
    final d = DateTime.now().difference(t);
    if (d.inMinutes < 1) return 'just now';
    if (d.inMinutes < 60) return '${d.inMinutes}m ago';
    if (d.inHours < 24) return '${d.inHours}h ago';
    if (d.inDays < 7) return '${d.inDays}d ago';
    return '${t.day}/${t.month}/${t.year}';
  }

  Widget _actions() {
    return Row(
      children: [
        if (_convId != null) ...[
          _ActionButton(icon: Icons.message_rounded, label: 'Message', onTap: () => Navigator.of(context).pop()),
          const SizedBox(width: 10),
          _ActionButton(icon: _muted ? Icons.notifications_off_rounded : Icons.notifications_rounded, label: _muted ? 'Unmute' : 'Mute', onTap: _toggleMute),
          const SizedBox(width: 10),
        ],
        _ActionButton(icon: _blocked ? Icons.lock_open_rounded : Icons.block_rounded, label: _blocked ? 'Unblock' : 'Block', onTap: _toggleBlock, tint: AppColors.danger),
        const SizedBox(width: 10),
        _ActionButton(icon: Icons.flag_rounded, label: 'Report', onTap: _report, tint: AppColors.warning),
      ],
    );
  }

  Widget _infoCard(IconData icon, String value, String label) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: SolidCard(
        padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
        child: Row(
          children: [
            Icon(icon, size: 20, color: AppColors.primary),
            const SizedBox(width: 14),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(value, style: AppText.body()),
                  const SizedBox(height: 1),
                  Text(label, style: AppText.caption(color: AppColors.textSecondary)),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _groupRow(({String id, String title, int memberCount}) g) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: SolidCard(
        padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
        child: Row(
          children: [
            const AuroraIconTile(icon: Icons.group_rounded),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(g.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.title()),
                  const SizedBox(height: 1),
                  Text('${g.memberCount} member${g.memberCount == 1 ? '' : 's'}', style: AppText.caption(color: AppColors.textSecondary)),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _mediaTabs() {
    final imgVid = _media.where((f) => f.kind == FileKind.image || f.kind == FileKind.video).length;
    final others = _media.length - imgVid;
    Widget tab(String label, bool selected, VoidCallback onTap) => Expanded(
          child: InkWell(
            onTap: onTap,
            borderRadius: BorderRadius.circular(10),
            child: Container(
              padding: const EdgeInsets.symmetric(vertical: 8),
              alignment: Alignment.center,
              decoration: BoxDecoration(
                color: selected ? AppColors.primary.withValues(alpha: 0.12) : Colors.transparent,
                borderRadius: BorderRadius.circular(10),
              ),
              child: Text(label, style: AppText.body(color: selected ? AppColors.primary : AppColors.textSecondary).copyWith(fontWeight: FontWeight.w700)),
            ),
          ),
        );
    return Row(children: [
      tab('Media ($imgVid)', !_showFiles, () => setState(() => _showFiles = false)),
      const SizedBox(width: 8),
      tab('Files ($others)', _showFiles, () => setState(() => _showFiles = true)),
    ]);
  }

  Widget _mediaGrid() {
    final items = _media.where((f) => f.kind == FileKind.image || f.kind == FileKind.video).toList();
    if (items.isEmpty) return _emptyMedia('No shared media yet');
    return GridView.builder(
      shrinkWrap: true,
      physics: const NeverScrollableScrollPhysics(),
      // 8px gutters and the card radius, so the grid belongs to the same screen
      // as the cards above it. At 4px and radius 6 it read as a contact sheet
      // pasted under the profile — square-cornered tiles crammed together while
      // every other surface on the page was softly rounded and spaced.
      gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(crossAxisCount: 3, crossAxisSpacing: 8, mainAxisSpacing: 8),
      itemCount: items.length,
      itemBuilder: (_, i) {
        final f = items[i];
        final api = ref.read(apiClientProvider);
        final url = f.kind == FileKind.video ? api.filePosterUrl(f.id) : api.fileContentUrl(f.id);
        return GestureDetector(
          onTap: () => openFile(context, ref, f),
          child: ClipRRect(
            borderRadius: BorderRadius.circular(AppRadii.listRow),
            child: Stack(
              fit: StackFit.expand,
              children: [
                CachedNetworkImage(
                  imageUrl: url,
                  httpHeaders: _headers,
                  fit: BoxFit.cover,
                  placeholder: (_, _) => Container(color: AppColors.bannerTint),
                  errorWidget: (_, _, _) => Container(
                    color: AppColors.bannerTint,
                    child: Icon(Icons.image_outlined, color: AppColors.textTertiary, size: 22),
                  ),
                ),
                if (f.kind == FileKind.video)
                  // A scrim under the glyph: a white play icon on a pale frame
                  // is invisible, and half this grid is screenshots.
                  Center(
                    child: Container(
                      width: 34,
                      height: 34,
                      decoration: BoxDecoration(shape: BoxShape.circle, color: Colors.black.withValues(alpha: 0.38)),
                      child: const Icon(Icons.play_arrow_rounded, color: Colors.white, size: 22),
                    ),
                  ),
              ],
            ),
          ),
        );
      },
    );
  }

  Widget _filesList() {
    final items = _media.where((f) => f.kind != FileKind.image && f.kind != FileKind.video).toList();
    if (items.isEmpty) return _emptyMedia('No shared files yet');
    return Column(
      children: [
        for (final f in items)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: SolidCard(
              padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
              onTap: () => openFile(context, ref, f),
              child: Row(
                children: [
                  Icon(Icons.insert_drive_file_rounded, color: AppColors.primary, size: 22),
                  const SizedBox(width: 12),
                  Expanded(child: Text(f.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.body())),
                  Text(formatBytes(f.sizeBytes), style: AppText.caption(color: AppColors.textSecondary)),
                ],
              ),
            ),
          ),
      ],
    );
  }

  Widget _emptyMedia(String text) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 28),
        child: Center(child: Text(text, style: AppText.body(color: AppColors.textSecondary))),
      );
}

class _ActionButton extends StatelessWidget {
  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final Color? tint;
  const _ActionButton({required this.icon, required this.label, required this.onTap, this.tint});

  @override
  Widget build(BuildContext context) {
    final color = tint ?? AppColors.primary;
    return Expanded(
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(14),
        child: Container(
          padding: const EdgeInsets.symmetric(vertical: 12),
          decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(14)),
          child: Column(
            children: [
              Icon(icon, color: color, size: 22),
              const SizedBox(height: 6),
              Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.caption(color: color).copyWith(fontWeight: FontWeight.w600)),
            ],
          ),
        ),
      ),
    );
  }
}
