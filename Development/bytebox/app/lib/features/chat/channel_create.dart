// Telegram-style channel creation, faithfully mirrored for ByteBox:
//   New Channel (name + description + photo)
//     → Channel Settings (public/private + public link OR invite link)
//       → Add Subscribers (multi-select contacts)
//         → the created channel.
//
// Like Telegram, the channel is minted at the name step (create-early), so the
// settings screen can show a real, live public-link availability check and a
// real invite link (Copy / Share), and the subscribers step adds people
// directly to the already-created channel. Styled to match Telegram's Android
// layout (Material toolbar, accent section headers, left radios) in a light
// theme — an original Flutter implementation of that flow.
import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';
import 'package:qr_flutter/qr_flutter.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import 'add_members_screen.dart';
import 'channel_view_screen.dart';
import 'realtime.dart';
import 'share_sheet.dart';
import 'tg_theme.dart';

/// iOS system green used for the "link is available" confirmation.
const _kAvailable = Color(0xFF34C759);

/// Entry point: opens the Telegram-style New Channel flow.
void openCreateChannel(BuildContext context, WidgetRef ref) {
  Navigator.of(context).push(MaterialPageRoute(builder: (_) => const NewChannelScreen()));
}

// ── Step 1: New Channel (name + description + photo) ──────────────────────
class NewChannelScreen extends ConsumerStatefulWidget {
  const NewChannelScreen({super.key});
  @override
  ConsumerState<NewChannelScreen> createState() => _NewChannelScreenState();
}

class _NewChannelScreenState extends ConsumerState<NewChannelScreen> {
  final _name = TextEditingController();
  final _about = TextEditingController();
  File? _photo;
  bool _canNext = false;
  bool _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _name.addListener(() {
      final ok = _name.text.trim().isNotEmpty;
      if (ok != _canNext) setState(() => _canNext = ok);
    });
  }

  @override
  void dispose() {
    _name.dispose();
    _about.dispose();
    super.dispose();
  }

  Future<void> _pickPhoto() async {
    final source = await showModalBottomSheet<ImageSource>(
      context: context,
      backgroundColor: Tg.cellBg,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(14))),
      builder: (ctx) => SafeArea(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          ListTile(
            leading: Icon(Icons.photo_camera_outlined, color: Tg.accent),
            title: Text('Take Photo', style: tgText(16, color: Tg.title)),
            onTap: () => Navigator.pop(ctx, ImageSource.camera),
          ),
          ListTile(
            leading: Icon(Icons.photo_library_outlined, color: Tg.accent),
            title: Text('Choose from Gallery', style: tgText(16, color: Tg.title)),
            onTap: () => Navigator.pop(ctx, ImageSource.gallery),
          ),
        ]),
      ),
    );
    if (source == null) return;
    final x = await ImagePicker().pickImage(source: source, imageQuality: 85, maxWidth: 1280);
    if (x == null) return;
    setState(() => _photo = File(x.path));
  }

  Future<void> _next() async {
    if (!_canNext || _busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    final api = ref.read(apiClientProvider);
    try {
      // Create-early: mint the channel now (private until the settings step),
      // then upload the photo if one was picked.
      var ch = await api.createChannel(
        title: _name.text.trim(),
        about: _about.text.trim(),
        visibility: 'private',
      );
      if (_photo != null) {
        try {
          ch = await api.uploadChannelAvatar(ch.id, _photo!);
        } catch (_) {/* non-fatal: photo can be set later */}
      }
      ref.invalidate(myChannelsProvider);
      if (!mounted) return;
      setState(() => _busy = false);
      Navigator.of(context).push(MaterialPageRoute(
        builder: (_) => ChannelSettingsScreen(channel: ch, hasPhoto: _photo != null),
      ));
    } catch (_) {
      setState(() {
        _busy = false;
        _error = 'Could not create the channel. Please try again.';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Tg.groupedBg,
      appBar: TgFormBar(
        title: 'New Channel',
        onBack: () => Navigator.of(context).pop(),
        actionEnabled: _canNext && !_busy,
        actionBusy: _busy,
        onAction: _next,
      ),
      body: ListView(
        children: [
          const SizedBox(height: 10),
          TgGroup(children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 10, 16, 10),
              child: Row(
                children: [
                  GestureDetector(
                    onTap: _pickPhoto,
                    child: Container(
                      width: 60,
                      height: 60,
                      alignment: Alignment.center,
                      decoration: BoxDecoration(
                        shape: BoxShape.circle,
                        color: Tg.accent,
                        image: _photo != null
                            ? DecorationImage(image: FileImage(_photo!), fit: BoxFit.cover)
                            : null,
                      ),
                      child: _photo != null
                          ? null
                          : const Icon(Icons.photo_camera_outlined, color: Colors.white, size: 27),
                    ),
                  ),
                  const SizedBox(width: 14),
                  Expanded(
                    child: TextField(
                      controller: _name,
                      autofocus: true,
                      style: tgText(17, color: Tg.title, weight: FontWeight.w400),
                      cursorColor: Tg.accent,
                      decoration: InputDecoration(
                        isDense: true,
                        hintText: 'Channel Name',
                        hintStyle: tgText(17, color: Tg.placeholder, weight: FontWeight.w400),
                        border: InputBorder.none,
                      ),
                    ),
                  ),
                ],
              ),
            ),
            const TgCellDivider(indent: 16),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
              child: TextField(
                controller: _about,
                minLines: 1,
                maxLines: 4,
                style: tgText(17, color: Tg.title, weight: FontWeight.w400),
                cursorColor: Tg.accent,
                decoration: InputDecoration(
                  isDense: true,
                  hintText: 'Description (optional)',
                  hintStyle: tgText(17, color: Tg.placeholder, weight: FontWeight.w400),
                  border: InputBorder.none,
                ),
              ),
            ),
          ]),
          const TgFooter('You can provide an optional description for your channel.'),
          if (_error != null)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 4, 16, 0),
              child: Text(_error!, style: tgText(13, color: Tg.destructive, letterSpacing: 0)),
            ),
        ],
      ),
    );
  }
}

// ── Step 2: Channel Settings (public/private + link) ──────────────────────
class ChannelSettingsScreen extends ConsumerStatefulWidget {
  final Channel channel;
  final bool hasPhoto;
  const ChannelSettingsScreen({super.key, required this.channel, this.hasPhoto = false});
  @override
  ConsumerState<ChannelSettingsScreen> createState() => _ChannelSettingsScreenState();
}

class _ChannelSettingsScreenState extends ConsumerState<ChannelSettingsScreen> {
  final _handle = TextEditingController();
  late bool _public = widget.channel.isPublic;
  late bool _approval = widget.channel.joinApproval;
  late bool _restrict = widget.channel.restrictSharing;
  Timer? _debounce;
  bool _checking = false;
  bool? _available; // null → nothing typed yet
  String? _availReason;
  String? _inviteUrl;
  bool _mintingInvite = false;
  bool _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _handle.addListener(_onHandleChanged);
    if (widget.channel.isPublic) _handle.text = widget.channel.handle ?? '';
    // Editing an existing private channel → surface its invite link right away.
    if (!_public) _ensureInvite();
  }

  /// Mints (or reuses) the channel's invite link for the private view.
  Future<void> _ensureInvite() async {
    if (_inviteUrl != null || _mintingInvite) return;
    setState(() => _mintingInvite = true);
    try {
      final url = await ref.read(apiClientProvider).createChannelInvite(widget.channel.id);
      if (mounted) setState(() => _inviteUrl = url);
    } catch (_) {/* keep "Generating link…" */}
    if (mounted) setState(() => _mintingInvite = false);
  }

  /// Live-saves the approve-new-members toggle (works for public + private).
  Future<void> _toggleApproval(bool v) async {
    final prev = _approval;
    setState(() => _approval = v);
    try {
      await ref.read(apiClientProvider).updateChannelSettings(widget.channel.id, joinApproval: v);
    } catch (_) {
      if (mounted) {
        setState(() => _approval = prev);
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not update approval')));
      }
    }
  }

  /// Live-saves the restrict-saving-content toggle (applies to public + private
  /// — subscribers can view but not save/forward/copy media).
  Future<void> _toggleRestrict(bool v) async {
    final prev = _restrict;
    setState(() => _restrict = v);
    try {
      await ref.read(apiClientProvider).updateChannelSettings(widget.channel.id, restrictSharing: v);
    } catch (_) {
      if (mounted) {
        setState(() => _restrict = prev);
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not update setting')));
      }
    }
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _handle.dispose();
    super.dispose();
  }

  void _onHandleChanged() {
    _debounce?.cancel();
    final h = _handle.text.trim();
    if (h.isEmpty) {
      setState(() {
        _checking = false;
        _available = null;
        _availReason = null;
      });
      return;
    }
    setState(() {
      _checking = true;
      _available = null;
    });
    _debounce = Timer(const Duration(milliseconds: 450), () async {
      try {
        final r = await ref.read(apiClientProvider).checkChannelHandle(h);
        if (!mounted || _handle.text.trim() != h) return;
        setState(() {
          _checking = false;
          _available = r.available;
          _availReason = r.reason;
        });
      } catch (_) {
        if (mounted) setState(() => _checking = false);
      }
    });
  }

  Future<void> _selectPrivate() async {
    setState(() => _public = false);
    await _ensureInvite();
  }

  Future<void> _copyInvite() async {
    if (_inviteUrl == null) return;
    await Clipboard.setData(ClipboardData(text: _inviteUrl!));
    if (mounted) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Link copied to clipboard')));
    }
  }

  Future<void> _shareInvite() async {
    if (_inviteUrl == null) return;
    await showShareSheet(context, text: _inviteUrl!, subject: 'Join ${widget.channel.title} on ByteBox');
  }

  /// The ⋮ menu on the invite-link row: Copy · Share · Revoke (Telegram parity).
  Future<void> _inviteMenu() async {
    if (_inviteUrl == null) return;
    final choice = await showModalBottomSheet<String>(
      context: context,
      backgroundColor: Tg.cellBg,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(14))),
      builder: (ctx) => SafeArea(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          ListTile(
            leading: Icon(Icons.copy_rounded, color: Tg.accent),
            title: Text('Copy Link', style: tgText(16, color: Tg.title)),
            onTap: () => Navigator.pop(ctx, 'copy'),
          ),
          ListTile(
            leading: Icon(Icons.reply_rounded, color: Tg.accent),
            title: Text('Share Link', style: tgText(16, color: Tg.title)),
            onTap: () => Navigator.pop(ctx, 'share'),
          ),
          ListTile(
            leading: Icon(Icons.qr_code_2_rounded, color: Tg.accent),
            title: Text('Get QR Code', style: tgText(16, color: Tg.title)),
            onTap: () => Navigator.pop(ctx, 'qr'),
          ),
          ListTile(
            leading: Icon(Icons.link_off_rounded, color: Tg.destructive),
            title: Text('Revoke Link', style: tgText(16, color: Tg.destructive)),
            onTap: () => Navigator.pop(ctx, 'revoke'),
          ),
        ]),
      ),
    );
    switch (choice) {
      case 'copy':
        _copyInvite();
      case 'share':
        _shareInvite();
      case 'qr':
        _showQr();
      case 'revoke':
        _revokeInvite();
    }
  }

  /// Telegram-style "Get QR code": a scannable QR of the invite link.
  Future<void> _showQr() async {
    final url = _inviteUrl;
    if (url == null) return;
    await showDialog<void>(
      context: context,
      builder: (ctx) => Dialog(
        backgroundColor: Tg.cellBg,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(22, 22, 22, 14),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(widget.channel.title, style: tgText(17, color: Tg.title, weight: FontWeight.w600)),
              const SizedBox(height: 4),
              Text('Scan to join this channel', style: tgText(13, color: Tg.subtitle)),
              const SizedBox(height: 18),
              Container(
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(14)),
                child: QrImageView(
                  data: url,
                  size: 216,
                  backgroundColor: Colors.white,
                  eyeStyle: QrEyeStyle(eyeShape: QrEyeShape.square, color: Tg.accent),
                  dataModuleStyle: const QrDataModuleStyle(dataModuleShape: QrDataModuleShape.square, color: Color(0xFF111111)),
                ),
              ),
              const SizedBox(height: 14),
              Text(url, textAlign: TextAlign.center, maxLines: 2, overflow: TextOverflow.ellipsis, style: tgText(12.5, color: Tg.subtitle)),
              const SizedBox(height: 8),
              Row(
                mainAxisAlignment: MainAxisAlignment.end,
                children: [
                  TextButton(onPressed: () => Navigator.pop(ctx), child: Text('Close', style: tgText(16, color: Tg.accent))),
                  const SizedBox(width: 4),
                  TextButton(
                    onPressed: () {
                      Navigator.pop(ctx);
                      _shareInvite();
                    },
                    child: Text('Share', style: tgText(16, color: Tg.accent, weight: FontWeight.w600)),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _revokeInvite() async {
    final current = _inviteUrl;
    if (current == null) return;
    final token = current.split('/').last;
    final messenger = ScaffoldMessenger.of(context);
    setState(() => _inviteUrl = null); // shows "Generating link…"
    try {
      final url = await ref.read(apiClientProvider).revokeChannelInvite(widget.channel.id, token);
      if (mounted) setState(() => _inviteUrl = url);
      messenger.showSnackBar(const SnackBar(content: Text('Invite link revoked. A new link was generated.')));
    } catch (_) {
      if (mounted) setState(() => _inviteUrl = current); // restore on failure
      messenger.showSnackBar(const SnackBar(content: Text('Could not revoke link')));
    }
  }

  bool get _canProceed => _busy ? false : (_public ? _available == true : true);

  Future<void> _proceed() async {
    if (!_canProceed) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    final api = ref.read(apiClientProvider);
    try {
      final ch = await api.updateChannelType(
        id: widget.channel.id,
        visibility: _public ? 'public' : 'private',
        handle: _public ? _handle.text.trim() : null,
      );
      ref.invalidate(myChannelsProvider);
      ref.invalidate(discoverChannelsProvider);
      if (!mounted) return;
      setState(() => _busy = false);
      Navigator.of(context).push(MaterialPageRoute(
        builder: (_) => AddSubscribersScreen(channel: ch),
      ));
    } catch (_) {
      setState(() {
        _busy = false;
        _error = 'Could not save — the link may be taken.';
      });
    }
  }

  Widget _linkFooter() {
    // The live availability line replaces the default help under the field.
    if (_checking) {
      return const TgFooter('Checking availability…');
    }
    if (_available == true) {
      return _StatusFooter('byteboxapp.com/${_handle.text.trim()} is available.', _kAvailable);
    }
    if (_available == false) {
      return _StatusFooter(_availReason ?? 'This link is already taken.', Tg.destructive);
    }
    return const TgFooter(
        'If you set a public link, other people will be able to find and join your channel. '
        'You can use a–z, 0–9 and underscores. Minimum length is 5 characters.');
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Tg.groupedBg,
      appBar: TgFormBar(
        title: 'Channel Settings',
        onBack: () => Navigator.of(context).pop(),
        actionEnabled: _canProceed,
        actionBusy: _busy,
        onAction: _proceed,
      ),
      body: ListView(
        children: [
          const TgSectionHeader('Channel type'),
          TgGroup(children: [
            TgRadioRow(
              title: 'Public Channel',
              subtitle: 'Public channels can be found in search, anyone can join them.',
              selected: _public,
              onTap: () => setState(() => _public = true),
            ),
            const TgCellDivider(indent: 16),
            TgRadioRow(
              title: 'Private Channel',
              subtitle: 'Private channels can only be joined via an invite link.',
              selected: !_public,
              onTap: _selectPrivate,
            ),
          ]),
          if (_public) ...[
            const TgSectionHeader('Public link'),
            TgGroup(children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
                child: Row(
                  children: [
                    Text('byteboxapp.com/', style: tgText(17, color: Tg.title, weight: FontWeight.w400)),
                    Expanded(
                      child: TextField(
                        controller: _handle,
                        autocorrect: false,
                        enableSuggestions: false,
                        style: tgText(17, color: Tg.title, weight: FontWeight.w400),
                        cursorColor: Tg.accent,
                        decoration: InputDecoration(
                          isDense: true,
                          hintText: 'link',
                          hintStyle: tgText(17, color: Tg.placeholder, weight: FontWeight.w400),
                          border: InputBorder.none,
                        ),
                      ),
                    ),
                    if (_checking)
                      SizedBox(
                          width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2, color: Tg.accent))
                    else if (_available == true)
                      const Icon(Icons.check_circle, color: _kAvailable, size: 20)
                    else if (_available == false)
                      Icon(Icons.cancel, color: Tg.destructive, size: 20),
                  ],
                ),
              ),
            ]),
            _linkFooter(),
          ] else ...[
            const TgSectionHeader('Invite link'),
            TgGroup(children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 13, 6, 13),
                child: Row(
                  children: [
                    Expanded(
                      child: Text(
                        _inviteUrl ?? 'Generating link…',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: tgText(17, color: Tg.accent, weight: FontWeight.w400),
                      ),
                    ),
                    GestureDetector(
                      onTap: _inviteUrl == null ? null : _inviteMenu,
                      behavior: HitTestBehavior.opaque,
                      child: Padding(
                        padding: EdgeInsets.all(8),
                        child: Icon(Icons.more_vert, color: Tg.icon, size: 22),
                      ),
                    ),
                  ],
                ),
              ),
            ]),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
              child: Row(
                children: [
                  Expanded(
                    child: _PillButton(
                      icon: Icons.copy_rounded,
                      label: 'Copy',
                      onTap: _inviteUrl == null ? null : _copyInvite,
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: _PillButton(
                      icon: Icons.reply_rounded,
                      label: 'Share',
                      onTap: _inviteUrl == null ? null : _shareInvite,
                    ),
                  ),
                ],
              ),
            ),
            const TgFooter(
                'People can join your channel by following this link. You can revoke the link any time.'),
          ],
          // Join approval is a private-channel feature only — a public channel
          // is open to anyone, so the toggle is hidden when Public is selected.
          if (!_public) ...[
            const TgSectionHeader('Members'),
            TgGroup(children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 8, 8, 8),
                child: Row(children: [
                  Expanded(child: Text('Approve new members', style: tgText(16, color: Tg.title, letterSpacing: 0))),
                  Switch(value: _approval, activeThumbColor: Tg.accent, onChanged: _toggleApproval),
                ]),
              ),
            ]),
            const TgFooter('An admin must approve users who want to join the channel.'),
          ],
          // Content protection — applies to both public and private channels.
          const TgSectionHeader('Content'),
          TgGroup(children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 8, 8, 8),
              child: Row(children: [
                Expanded(child: Text('Restrict saving content', style: tgText(16, color: Tg.title, letterSpacing: 0))),
                Switch(value: _restrict, activeThumbColor: Tg.accent, onChanged: _toggleRestrict),
              ]),
            ),
          ]),
          const TgFooter('Subscribers can view but not save, forward, or copy content.'),
          if (_error != null)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
              child: Text(_error!, style: tgText(13, color: Tg.destructive, letterSpacing: 0)),
            ),
        ],
      ),
    );
  }
}

// ── Step 3: Add Subscribers (multi-select contacts) ───────────────────────
class AddSubscribersScreen extends ConsumerStatefulWidget {
  final Channel channel;
  const AddSubscribersScreen({super.key, required this.channel});
  @override
  ConsumerState<AddSubscribersScreen> createState() => _AddSubscribersScreenState();
}

class _AddSubscribersScreenState extends ConsumerState<AddSubscribersScreen> {
  final _search = TextEditingController();
  final Set<String> _selected = {};
  final Map<String, RelationUser> _byId = {};
  String _query = '';
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _search.addListener(() => setState(() => _query = _search.text.trim().toLowerCase()));
    _syncDevice();
  }

  // Fold phone-book matches into the picker (best-effort) so you can add people
  // from your device contacts, not just those already saved in ByteBox.
  Future<void> _syncDevice() async {
    final matched = await syncDeviceContactsToByteBox(ref);
    if (matched && mounted) ref.invalidate(contactsProvider);
  }

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  void _toggle(RelationUser u) {
    setState(() {
      if (_selected.contains(u.id)) {
        _selected.remove(u.id);
      } else {
        _selected.add(u.id);
        _byId[u.id] = u;
      }
    });
  }

  Future<void> _finish() async {
    if (_busy) return;
    setState(() => _busy = true);
    final api = ref.read(apiClientProvider);
    final nav = Navigator.of(context);
    final messenger = ScaffoldMessenger.of(context);
    try {
      if (_selected.isNotEmpty) {
        await api.addChannelMembers(widget.channel.id, _selected.toList());
      }
      ref.invalidate(myChannelsProvider);
      // Tear down the whole creation stack, then open the finished channel.
      nav.popUntil((r) => r.isFirst);
      nav.push(MaterialPageRoute(builder: (_) => ChannelViewScreen(channelId: widget.channel.id)));
    } catch (_) {
      setState(() => _busy = false);
      messenger.showSnackBar(const SnackBar(content: Text('Could not add subscribers')));
    }
  }

  @override
  Widget build(BuildContext context) {
    final contacts = ref.watch(contactsProvider);
    final n = _selected.length;
    return Scaffold(
      backgroundColor: Tg.listBg,
      appBar: _SubsHeader(
        subtitle: n == 0 ? 'up to 200,000 members' : '$n member${n == 1 ? '' : 's'}',
        onBack: () => Navigator.of(context).pop(),
      ),
      floatingActionButton: FloatingActionButton(
        onPressed: _busy ? null : _finish,
        backgroundColor: Tg.accent,
        child: _busy
            ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.4, color: Colors.white))
            : const Icon(Icons.arrow_forward, color: Colors.white),
      ),
      body: Column(
        children: [
          // Search
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
            child: Container(
              height: 38,
              decoration: BoxDecoration(color: Tg.searchBg, borderRadius: BorderRadius.circular(10)),
              child: Row(
                children: [
                  const SizedBox(width: 8),
                  Icon(Icons.search, color: Tg.searchText, size: 20),
                  const SizedBox(width: 6),
                  Expanded(
                    child: TextField(
                      controller: _search,
                      style: tgText(16, color: Tg.title),
                      cursorColor: Tg.accent,
                      decoration: InputDecoration(
                        isDense: true,
                        hintText: 'Add people to your channel',
                        hintStyle: tgText(16, color: Tg.searchText),
                        border: InputBorder.none,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
          // Selected chips
          if (_selected.isNotEmpty)
            SizedBox(
              height: 84,
              child: ListView(
                scrollDirection: Axis.horizontal,
                padding: const EdgeInsets.symmetric(horizontal: 10),
                children: [
                  for (final id in _selected)
                    if (_byId[id] != null) _SelectedChip(user: _byId[id]!, onRemove: () => _toggle(_byId[id]!)),
                ],
              ),
            ),
          Divider(height: 0.5, thickness: 0.5, color: Tg.separator),
          // Contact list
          Expanded(
            child: contacts.when(
              loading: () => Center(child: CircularProgressIndicator(color: Tg.accent)),
              error: (e, _) => Center(child: Text('Could not load contacts', style: tgText(15, color: Tg.subtitle))),
              data: (all) {
                final list = _query.isEmpty
                    ? all
                    : all.where((u) =>
                        u.name.toLowerCase().contains(_query) ||
                        (u.username ?? '').toLowerCase().contains(_query)).toList();
                if (list.isEmpty) {
                  return Center(child: Text('No contacts found', style: tgText(15, color: Tg.subtitle)));
                }
                return ListView.builder(
                  itemCount: list.length,
                  itemBuilder: (_, i) {
                    final u = list[i];
                    final sel = _selected.contains(u.id);
                    return _ContactRow(user: u, selected: sel, onTap: () => _toggle(u));
                  },
                );
              },
            ),
          ),
        ],
      ),
    );
  }
}

/// Header for Add Subscribers: back arrow + title + a live "N members" subtitle.
class _SubsHeader extends StatelessWidget implements PreferredSizeWidget {
  final String subtitle;
  final VoidCallback onBack;
  const _SubsHeader({required this.subtitle, required this.onBack});
  @override
  Size get preferredSize => const Size.fromHeight(56);
  @override
  Widget build(BuildContext context) {
    return Container(
      padding: EdgeInsets.only(top: MediaQuery.of(context).padding.top),
      decoration: BoxDecoration(
        color: Tg.barBg,
        border: Border(bottom: BorderSide(color: Tg.barHairline, width: 0.5)),
      ),
      child: SizedBox(
        height: 56,
        child: Row(
          children: [
            IconButton(
              icon: Icon(Icons.arrow_back, color: Tg.title, size: 24),
              onPressed: onBack,
            ),
            Column(
              mainAxisAlignment: MainAxisAlignment.center,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('Add Subscribers', style: tgText(18, color: Tg.title, weight: FontWeight.w600, letterSpacing: 0)),
                Text(subtitle, style: tgText(12.5, color: Tg.subtitle, letterSpacing: 0)),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _ContactRow extends StatelessWidget {
  final RelationUser user;
  final bool selected;
  final VoidCallback onTap;
  const _ContactRow({required this.user, required this.selected, required this.onTap});
  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 7, 16, 7),
        child: Row(
          children: [
            _ContactAvatar(user: user, size: 46),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(user.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(16.5, color: Tg.title)),
                  if ((user.username ?? '').isNotEmpty)
                    Text('@${user.username}', maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(13.5, color: Tg.subtitle)),
                ],
              ),
            ),
            const SizedBox(width: 10),
            selected
                ? Container(
                    width: 24,
                    height: 24,
                    decoration: BoxDecoration(shape: BoxShape.circle, color: Tg.accent),
                    child: const Icon(Icons.check, color: Colors.white, size: 16),
                  )
                : Container(
                    width: 24,
                    height: 24,
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      border: Border.all(color: Tg.fieldBorder, width: 1.5),
                    ),
                  ),
          ],
        ),
      ),
    );
  }
}

class _SelectedChip extends StatelessWidget {
  final RelationUser user;
  final VoidCallback onRemove;
  const _SelectedChip({required this.user, required this.onRemove});
  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 6),
      child: SizedBox(
        width: 62,
        child: Column(
          children: [
            Stack(
              clipBehavior: Clip.none,
              children: [
                _ContactAvatar(user: user, size: 54),
                Positioned(
                  right: -2,
                  top: -2,
                  child: GestureDetector(
                    onTap: onRemove,
                    child: Container(
                      width: 22,
                      height: 22,
                      decoration: BoxDecoration(
                        shape: BoxShape.circle,
                        color: Tg.muteGray,
                        border: Border.all(color: Tg.listBg, width: 2),
                      ),
                      child: const Icon(Icons.close, color: Colors.white, size: 13),
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 3),
            Text(
              user.name.split(' ').first,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: tgText(12, color: Tg.title),
            ),
          ],
        ),
      ),
    );
  }
}

/// Contact avatar: network image when available, else a gradient initial.
class _ContactAvatar extends StatelessWidget {
  final RelationUser user;
  final double size;
  const _ContactAvatar({required this.user, required this.size});
  @override
  Widget build(BuildContext context) {
    final url = user.avatarUrl;
    if (url != null && url.isNotEmpty) {
      return ClipOval(
        child: Image.network(
          url,
          width: size,
          height: size,
          fit: BoxFit.cover,
          errorBuilder: (_, __, ___) => TgAvatar(label: user.name, size: size),
        ),
      );
    }
    return TgAvatar(label: user.name, size: size);
  }
}

// ── Reusable Telegram grouped-list primitives ─────────────────────────────

/// Telegram (Android) toolbar: back arrow · left-aligned bold title · ✓ action.
class TgFormBar extends StatelessWidget implements PreferredSizeWidget {
  final String title;
  final VoidCallback onBack;
  final bool actionEnabled;
  final bool actionBusy;
  final VoidCallback onAction;
  const TgFormBar({
    super.key,
    required this.title,
    required this.onBack,
    required this.actionEnabled,
    this.actionBusy = false,
    required this.onAction,
  });

  @override
  Size get preferredSize => const Size.fromHeight(56);

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: EdgeInsets.only(top: MediaQuery.of(context).padding.top),
      decoration: BoxDecoration(
        color: Tg.barBg,
        border: Border(bottom: BorderSide(color: Tg.barHairline, width: 0.5)),
      ),
      child: SizedBox(
        height: 56,
        child: Row(
          children: [
            IconButton(
              icon: Icon(Icons.arrow_back, color: Tg.title, size: 24),
              onPressed: onBack,
            ),
            Expanded(
              child: Text(title, style: tgText(19, color: Tg.title, weight: FontWeight.w600, letterSpacing: 0)),
            ),
            actionBusy
                ? Padding(
                    padding: EdgeInsets.all(16),
                    child: SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.2, color: Tg.accent)),
                  )
                : IconButton(
                    icon: Icon(Icons.check, color: actionEnabled ? Tg.accent : Tg.placeholder, size: 26),
                    onPressed: actionEnabled ? onAction : null,
                  ),
          ],
        ),
      ),
    );
  }
}

/// A flat, edge-to-edge white section (Telegram Android grouped list).
/// A settings section: a rounded card with room around it, on the grouped
/// background.
///
/// This used to be a full-bleed white band separated from the next one by a
/// grey stripe — the iOS grouped-table look. Everywhere else in the app a
/// section is a card with margins and soft corners, so the channel and group
/// info screens read as though they had been lifted out of a different product.
class TgGroup extends StatelessWidget {
  final List<Widget> children;
  const TgGroup({super.key, required this.children});
  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.symmetric(horizontal: 12),
      decoration: BoxDecoration(color: Tg.cellBg, borderRadius: BorderRadius.circular(14)),
      // Clipped so a row's ink splash and any divider stop at the rounded
      // corner instead of squaring it off again.
      clipBehavior: Clip.antiAlias,
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: children),
    );
  }
}

class TgCellDivider extends StatelessWidget {
  final double indent;
  const TgCellDivider({super.key, this.indent = 0});
  @override
  Widget build(BuildContext context) => Container(height: 0.5, margin: EdgeInsets.only(left: indent), color: Tg.cellSeparator);
}

/// Telegram Android section header: accent, sentence-case, above the section.
class TgSectionHeader extends StatelessWidget {
  final String text;
  const TgSectionHeader(this.text, {super.key});
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 18, 16, 8),
        child: Text(text, style: tgText(14, color: Tg.accent, weight: FontWeight.w500, letterSpacing: 0)),
      );
}

class TgFooter extends StatelessWidget {
  final String text;
  const TgFooter(this.text, {super.key});
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
        child: Text(text, style: tgText(13, color: Tg.groupFooter, weight: FontWeight.w400, height: 1.3, letterSpacing: 0)),
      );
}

/// Footer variant that tints its text (used for the live link-availability line).
class _StatusFooter extends StatelessWidget {
  final String text;
  final Color color;
  const _StatusFooter(this.text, this.color);
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
        child: Text(text, style: tgText(13, color: color, weight: FontWeight.w400, height: 1.3, letterSpacing: 0)),
      );
}

/// Telegram Android radio row: a left filled-circle radio, then title+subtitle.
class TgRadioRow extends StatelessWidget {
  final String title;
  final String subtitle;
  final bool selected;
  final VoidCallback onTap;
  const TgRadioRow({super.key, required this.title, required this.subtitle, required this.selected, required this.onTap});
  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(
              padding: const EdgeInsets.only(top: 1, right: 16),
              child: _RadioDot(selected: selected),
            ),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(title, style: tgText(16, color: Tg.title, weight: FontWeight.w400, letterSpacing: 0)),
                  const SizedBox(height: 3),
                  Text(subtitle, style: tgText(13.5, color: Tg.subtitle, weight: FontWeight.w400, height: 1.3, letterSpacing: 0)),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// A Material-style radio indicator: accent ring + inner dot when selected.
class _RadioDot extends StatelessWidget {
  final bool selected;
  const _RadioDot({required this.selected});
  @override
  Widget build(BuildContext context) {
    return Container(
      width: 22,
      height: 22,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        border: Border.all(color: selected ? Tg.accent : const Color(0xFFBFC4CC), width: 2),
      ),
      child: selected
          ? Center(
              child: Container(
                width: 12,
                height: 12,
                decoration: BoxDecoration(shape: BoxShape.circle, color: Tg.accent),
              ),
            )
          : null,
    );
  }
}

/// A filled accent pill button (Copy / Share on the invite-link screen).
class _PillButton extends StatelessWidget {
  final IconData icon;
  final String label;
  final VoidCallback? onTap;
  const _PillButton({required this.icon, required this.label, this.onTap});
  @override
  Widget build(BuildContext context) {
    final enabled = onTap != null;
    return GestureDetector(
      onTap: onTap,
      child: Container(
        height: 44,
        alignment: Alignment.center,
        decoration: BoxDecoration(
          color: enabled ? Tg.accent : Tg.accent.withValues(alpha: 0.4),
          borderRadius: BorderRadius.circular(10),
        ),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Icon(icon, color: Colors.white, size: 19),
            const SizedBox(width: 8),
            Text(label, style: tgText(16, color: Colors.white, weight: FontWeight.w600)),
          ],
        ),
      ),
    );
  }
}
