import 'dart:async';
import 'dart:io';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geolocator/geolocator.dart';
import 'package:image_picker/image_picker.dart';
import 'package:share_plus/share_plus.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../core/session.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import 'album_grid.dart';
import 'attach_sheet.dart';
import 'attachment_open.dart';
import 'channel_info_screen.dart';
import 'channel_search_screen.dart';
import 'post_comments_screen.dart';
import 'realtime.dart';
import 'rich_card.dart';
import 'rich_compose.dart';
import 'scheduled_posts_screen.dart';
import 'tg_theme.dart';

class ChannelViewScreen extends ConsumerStatefulWidget {
  final String channelId;
  const ChannelViewScreen({super.key, required this.channelId});

  @override
  ConsumerState<ChannelViewScreen> createState() => _ChannelViewScreenState();
}

class _ChannelViewScreenState extends ConsumerState<ChannelViewScreen> {
  final _input = TextEditingController();
  final _scroll = ScrollController();
  final List<ChannelPost> _posts = [];
  final Set<String> _ids = {};
  StreamSubscription<Map<String, dynamic>>? _sub;
  Channel? _channel;
  bool _loading = true;
  bool _posting = false;
  int _photoVersion = 0; // cache-bust avatar/banner after an upload
  bool _busySub = false;
  bool _attaching = false;
  Map<String, String> _authHeaders = const {};

  @override
  void initState() {
    super.initState();
    ref.read(apiClientProvider).authHeaders().then((h) {
      if (mounted) setState(() => _authHeaders = h);
    });
    _load();
    _sub = ref.read(realtimeProvider).events.listen(_onRealtime);
  }

  String get _myId => ref.read(sessionProvider).user?.id ?? '';

  void _onRealtime(Map<String, dynamic> e) {
    if (e['channel_id'] != widget.channelId) return;
    switch (e['type']) {
      case 'channel_post':
        _append([ChannelPost.fromJson(e['post'] as Map<String, dynamic>)]);
      case 'reaction':
        if (e['scope'] != 'post') return;
        if (e['user_id'] == _myId) return; // our own action already applied
        _applyPostReactionDelta(e['post_id'] as String?, e['emoji'] as String?, e['on'] == true);
    }
  }

  void _applyPostReactionDelta(String? postId, String? emoji, bool on) {
    if (postId == null || emoji == null) return;
    final i = _posts.indexWhere((p) => p.id == postId);
    if (i < 0) return;
    final list = List<Reaction>.from(_posts[i].reactions);
    final ri = list.indexWhere((r) => r.emoji == emoji);
    if (on) {
      if (ri >= 0) {
        list[ri] = Reaction(emoji: emoji, count: list[ri].count + 1, reacted: list[ri].reacted);
      } else {
        list.add(Reaction(emoji: emoji, count: 1));
      }
    } else if (ri >= 0) {
      final c = list[ri].count - 1;
      if (c <= 0) {
        list.removeAt(ri);
      } else {
        list[ri] = Reaction(emoji: emoji, count: c, reacted: list[ri].reacted);
      }
    }
    _posts[i] = _posts[i].copyWith(reactions: list);
    if (mounted) setState(() {});
  }

  Future<void> _reactPost(ChannelPost post, String emoji) async {
    try {
      final tally = await ref.read(apiClientProvider).reactPost(widget.channelId, post.id, emoji);
      final i = _posts.indexWhere((p) => p.id == post.id);
      if (i >= 0 && mounted) setState(() => _posts[i] = _posts[i].copyWith(reactions: tally));
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not react')));
    }
  }

  void _pickReaction(ChannelPost post) {
    const emojis = ['👍', '❤️', '😂', '😮', '😢', '🙏', '🔥', '🎉'];
    showModalBottomSheet<void>(
      context: context,
      builder: (ctx) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 20),
          child: Wrap(
            alignment: WrapAlignment.spaceAround,
            spacing: 8,
            runSpacing: 12,
            children: emojis
                .map((em) => GestureDetector(
                      onTap: () {
                        Navigator.pop(ctx);
                        _reactPost(post, em);
                      },
                      child: Text(em, style: const TextStyle(fontSize: 30)),
                    ))
                .toList(),
          ),
        ),
      ),
    );
  }

  Future<void> _load() async {
    final api = ref.read(apiClientProvider);
    try {
      _channel = await api.getChannel(widget.channelId);
      final posts = await api.listChannelPosts(widget.channelId);
      _append(posts.reversed.toList());
    } catch (_) {/* show error state */}
    if (mounted) setState(() => _loading = false);
  }

  void _append(List<ChannelPost> incoming) {
    var changed = false;
    for (final p in incoming) {
      if (_ids.add(p.id)) {
        _posts.add(p);
        changed = true;
      }
    }
    if (changed) {
      _posts.sort((a, b) => a.seq.compareTo(b.seq));
      if (mounted) setState(() {});
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (_scroll.hasClients) _scroll.animateTo(_scroll.position.maxScrollExtent, duration: const Duration(milliseconds: 200), curve: Curves.easeOut);
      });
    }
  }

  Future<void> _toggleMute() async {
    final ch = _channel;
    if (ch == null) return;
    final want = !ch.muted;
    setState(() => _channel = ch.copyWith(muted: want));
    final messenger = ScaffoldMessenger.of(context);
    try {
      await ref.read(apiClientProvider).setChannelMuted(widget.channelId, want);
      messenger.showSnackBar(SnackBar(content: Text(want ? 'Notifications muted' : 'Notifications unmuted')));
    } catch (_) {
      if (mounted) setState(() => _channel = _channel?.copyWith(muted: !want));
      messenger.showSnackBar(const SnackBar(content: Text('Could not update notifications')));
    }
  }

  Future<void> _subscribe() async {
    if (_busySub) return;
    setState(() => _busySub = true);
    try {
      await ref.read(apiClientProvider).subscribeChannel(widget.channelId);
      _channel = await ref.read(apiClientProvider).getChannel(widget.channelId);
      ref.invalidate(myChannelsProvider);
    } catch (e) {
      // Surfaces "This channel is full — …" and any other server-side reason.
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(apiErrorMessage(e, fallback: 'Could not join this channel.'))),
        );
      }
    }
    if (mounted) setState(() => _busySub = false);
  }

  Future<void> _post() async {
    final text = _input.text.trim();
    if (text.isEmpty || _posting) return;
    setState(() => _posting = true);
    _input.clear();
    try {
      final p = await ref.read(apiClientProvider).createChannelPost(widget.channelId, body: text);
      _append([p]);
    } catch (_) {
      _input.text = text;
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not post')));
    }
    if (mounted) setState(() => _posting = false);
  }

  /// Telegram-style tabbed attach sheet: inline gallery multi-select (album),
  /// File/Music pickers, and the single-shot Location · Poll · Contact flows.
  Future<void> _attachMenu() async {
    if (_attaching || _posting) return;
    final res = await showAttachSheet(context);
    if (res == null || !mounted) return;
    switch (res.action) {
      case AttachAction.album:
        await _sendAlbum(res.files);
      case AttachAction.location:
        await _shareLocation();
      case AttachAction.poll:
        await _createPoll();
      case AttachAction.contact:
        await _shareContact();
    }
  }

  /// Uploads the picked files and publishes them as one album post.
  Future<void> _sendAlbum(List<File> files) async {
    if (files.isEmpty || _attaching || _posting) return;
    setState(() => _attaching = true);
    final messenger = ScaffoldMessenger.of(context);
    await uploadAndSendAlbum(
      ref: ref,
      files: files,
      messenger: messenger,
      post: (ids) async {
        final p = await ref.read(apiClientProvider).createChannelPost(widget.channelId, fileIds: ids);
        _append([p]);
      },
    );
    if (mounted) setState(() => _attaching = false);
  }

  Future<void> _postRich(String kind, Map<String, dynamic> meta) async {
    if (_posting) return;
    setState(() => _posting = true);
    try {
      final p = await ref.read(apiClientProvider).createChannelPost(widget.channelId, kind: kind, meta: meta);
      _append([p]);
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not post')));
    }
    if (mounted) setState(() => _posting = false);
  }

  Future<void> _shareLocation() async {
    final messenger = ScaffoldMessenger.of(context);
    try {
      var perm = await Geolocator.checkPermission();
      if (perm == LocationPermission.denied) perm = await Geolocator.requestPermission();
      if (perm == LocationPermission.denied || perm == LocationPermission.deniedForever) {
        messenger.showSnackBar(const SnackBar(content: Text('Location permission denied')));
        return;
      }
      if (!await Geolocator.isLocationServiceEnabled()) {
        messenger.showSnackBar(const SnackBar(content: Text('Turn on location to share it')));
        return;
      }
      final pos = await Geolocator.getCurrentPosition();
      await _postRich('location', {'lat': pos.latitude, 'lng': pos.longitude});
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not get your location')));
    }
  }

  Future<void> _createPoll() async {
    final poll = await showModalBottomSheet<Map<String, dynamic>>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.white,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(16))),
      builder: (_) => const PollComposer(),
    );
    if (poll != null) await _postRich('poll', poll);
  }

  Future<void> _shareContact() async {
    final contact = await showDialog<Map<String, dynamic>>(
      context: context,
      builder: (_) => const ContactDialog(),
    );
    if (contact != null) await _postRich('contact', contact);
  }

  Future<void> _votePoll(ChannelPost post, int option) async {
    try {
      final poll = await ref.read(apiClientProvider).votePoll(widget.channelId, post.id, option);
      final i = _posts.indexWhere((p) => p.id == post.id);
      if (i >= 0 && mounted) setState(() => _posts[i] = _posts[i].copyWith(poll: poll));
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not vote')));
    }
  }

  Future<void> _uploadAndPost(File file) async {
    if (_attaching || _posting) return;
    setState(() => _attaching = true);
    final api = ref.read(apiClientProvider);
    try {
      final f = await api.uploadFile(file: file);
      final p = await api.createChannelPost(widget.channelId, fileId: f.id);
      _append([p]);
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not post file')));
    }
    if (mounted) setState(() => _attaching = false);
  }

  Future<void> _quickCamera() async {
    if (_attaching || _posting) return;
    final x = await ImagePicker().pickImage(source: ImageSource.camera, imageQuality: 88, maxWidth: 1920);
    if (x != null) await _uploadAndPost(File(x.path));
  }

  // Sets the channel photo (avatar). Telegram-style — no separate banner.
  Future<void> _photoMenu() async {
    final res = await FilePicker.platform.pickFiles(type: FileType.image);
    final path = res?.files.single.path;
    if (path == null) return;
    final api = ref.read(apiClientProvider);
    try {
      final ch = await api.uploadChannelAvatar(widget.channelId, File(path));
      if (mounted) {
        setState(() {
          _channel = ch;
          _photoVersion++;
        });
      }
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not upload photo')));
    }
  }

  Future<void> _shareInviteLink() async {
    final messenger = ScaffoldMessenger.of(context);
    try {
      final url = await ref.read(apiClientProvider).createChannelInvite(widget.channelId);
      await Share.share(url, subject: 'Join ${_channel?.title ?? 'my channel'} on ByteBox');
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not create invite link')));
    }
  }

  Future<void> _deleteChannel() async {
    final messenger = ScaffoldMessenger.of(context);
    final nav = Navigator.of(context);
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: AppColors.surface,
        title: Text('Delete channel?', style: AppText.title()),
        content: Text('This deletes the channel and all its posts for every subscriber. This cannot be undone.', style: AppText.body(color: AppColors.textSecondary)),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text('Cancel', style: AppText.body(color: AppColors.textSecondary))),
          TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text('Delete', style: AppText.body(color: AppColors.danger).copyWith(fontWeight: FontWeight.w700))),
        ],
      ),
    );
    if (ok != true) return;
    try {
      await ref.read(apiClientProvider).deleteChannel(widget.channelId);
      ref.invalidate(myChannelsProvider);
      nav.popUntil((r) => r.isFirst);
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not delete channel')));
    }
  }

  Future<void> _sharePost(ChannelPost post) async {
    try {
      final n = await ref.read(apiClientProvider).shareChannelPost(widget.channelId, post.id);
      final i = _posts.indexWhere((p) => p.id == post.id);
      if (i >= 0 && mounted) setState(() => _posts[i] = _posts[i].copyWith(shares: n));
      final text = post.body.isNotEmpty ? '${post.body}\n\n— via ByteBox' : 'Shared from ByteBox';
      await Share.share(text);
    } catch (_) {/* best effort */}
  }

  Future<void> _togglePin(ChannelPost post) async {
    final messenger = ScaffoldMessenger.of(context);
    final want = !post.pinned;
    setState(() {
      final i = _posts.indexWhere((p) => p.id == post.id);
      if (i >= 0) _posts[i] = _posts[i].copyWith(pinned: want);
    });
    try {
      await ref.read(apiClientProvider).pinChannelPost(widget.channelId, post.id, want);
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not update pin')));
    }
  }

  @override
  void dispose() {
    _sub?.cancel();
    _input.dispose();
    _scroll.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final myId = ref.watch(sessionProvider).user?.id ?? '';
    final ch = _channel;
    final isAdmin = ch != null && ch.ownerId == myId;
    final canSubscribe = ch != null && ch.isPublic && !ch.subscribed && !isAdmin;

    return Scaffold(
      backgroundColor: Tg.wallpaperTop,
      appBar: _ChannelBar(
        channel: ch,
        version: _photoVersion,
        api: ref.read(apiClientProvider),
        isAdmin: isAdmin,
        canMute: ch != null && (isAdmin || ch.subscribed),
        muted: ch?.muted ?? false,
        onToggleMute: _toggleMute,
        onTitle: () async {
          if (ch == null) return;
          final updated = await Navigator.of(context).push<Channel>(
            MaterialPageRoute(builder: (_) => ChannelInfoScreen(channel: ch, isAdmin: isAdmin)),
          );
          if (updated != null && mounted) setState(() => _channel = updated);
        },
        onBack: () => Navigator.of(context).pop(),
        onSearch: () => Navigator.of(context).push(
          MaterialPageRoute(builder: (_) => ChannelSearchScreen(channelId: widget.channelId)),
        ),
        onScheduled: () => Navigator.of(context).push(
          MaterialPageRoute(builder: (_) => ScheduledPostsScreen(channelId: widget.channelId)),
        ),
        onPhoto: _photoMenu,
        onInvite: _shareInviteLink,
        onDelete: _deleteChannel,
      ),
      body: TgWallpaper(
        child: Column(
          children: [
            Expanded(
              child: _loading
                  ? const Center(child: CircularProgressIndicator(color: Tg.accent))
                  : _posts.isEmpty
                      ? _EmptyState(isAdmin: isAdmin)
                      : ListView.builder(
                          controller: _scroll,
                          padding: const EdgeInsets.symmetric(vertical: 10),
                          itemCount: _posts.length,
                          itemBuilder: (_, i) => _PostCard(
                            post: _posts[i],
                            channelId: widget.channelId,
                            headers: _authHeaders,
                            api: ref.read(apiClientProvider),
                            isAdmin: isAdmin,
                            onReactTap: (emoji) => _reactPost(_posts[i], emoji),
                            onAddReaction: () => _pickReaction(_posts[i]),
                            onShare: () => _sharePost(_posts[i]),
                            onTogglePin: () => _togglePin(_posts[i]),
                            onVote: (opt) => _votePoll(_posts[i], opt),
                          ),
                        ),
            ),
            if (isAdmin)
              _Composer(controller: _input, posting: _posting, attaching: _attaching, onPost: _post, onAttach: _attachMenu, onCamera: _quickCamera)
            else if (canSubscribe)
              _JoinBar(busy: _busySub, onJoin: _subscribe),
          ],
        ),
      ),
    );
  }
}

/// Telegram-style channel header: back · avatar · name + subscriber count · ⋮.
class _ChannelBar extends StatelessWidget implements PreferredSizeWidget {
  final Channel? channel;
  final int version;
  final ApiClient api;
  final bool isAdmin;
  final bool canMute;
  final bool muted;
  final VoidCallback onBack;
  final VoidCallback onSearch;
  final VoidCallback onScheduled;
  final VoidCallback onPhoto;
  final VoidCallback onInvite;
  final VoidCallback onDelete;
  final VoidCallback onToggleMute;
  final VoidCallback onTitle;
  const _ChannelBar({
    required this.channel,
    required this.version,
    required this.api,
    required this.isAdmin,
    required this.canMute,
    required this.muted,
    required this.onBack,
    required this.onSearch,
    required this.onScheduled,
    required this.onPhoto,
    required this.onInvite,
    required this.onDelete,
    required this.onToggleMute,
    required this.onTitle,
  });

  @override
  Size get preferredSize => const Size.fromHeight(56);

  @override
  Widget build(BuildContext context) {
    final ch = channel;
    final subs = ch == null ? '' : '${ch.subscribers} subscriber${ch.subscribers == 1 ? '' : 's'}';
    return Container(
      padding: EdgeInsets.only(top: MediaQuery.of(context).padding.top),
      decoration: const BoxDecoration(
        color: Tg.barBg,
        border: Border(bottom: BorderSide(color: Tg.barHairline, width: 0.5)),
      ),
      child: SizedBox(
        height: 56,
        child: Row(
          children: [
            IconButton(icon: const Icon(Icons.arrow_back, color: Tg.title, size: 24), onPressed: onBack),
            Expanded(
              child: GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: ch == null ? null : onTitle,
                child: Row(
                  children: [
                    if (ch != null) _ChannelAvatar(channel: ch, version: version, size: 38),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Column(
                        mainAxisAlignment: MainAxisAlignment.center,
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(ch?.title ?? 'Channel',
                              maxLines: 1, overflow: TextOverflow.ellipsis,
                              style: tgText(16.5, color: Tg.title, weight: FontWeight.w600, letterSpacing: 0)),
                          if (subs.isNotEmpty)
                            Text(subs, style: tgText(12.5, color: Tg.subtitle, letterSpacing: 0)),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ),
            IconButton(icon: const Icon(Icons.search, color: Tg.title, size: 23), onPressed: onSearch),
            if (isAdmin || canMute)
              PopupMenuButton<String>(
                icon: const Icon(Icons.more_vert, color: Tg.title, size: 23),
                onSelected: (v) {
                  switch (v) {
                    case 'mute':
                      onToggleMute();
                    case 'scheduled':
                      onScheduled();
                    case 'photo':
                      onPhoto();
                    case 'invite':
                      onInvite();
                    case 'delete':
                      onDelete();
                  }
                },
                itemBuilder: (_) => [
                  if (canMute)
                    PopupMenuItem(
                      value: 'mute',
                      child: _MenuRow(
                        icon: muted ? Icons.notifications_off_outlined : Icons.notifications_outlined,
                        label: muted ? 'Unmute notifications' : 'Mute notifications',
                      ),
                    ),
                  if (isAdmin) ...const [
                    PopupMenuItem(value: 'scheduled', child: _MenuRow(icon: Icons.schedule_rounded, label: 'Scheduled posts')),
                    PopupMenuItem(value: 'photo', child: _MenuRow(icon: Icons.add_a_photo_outlined, label: 'Set channel photo')),
                    PopupMenuItem(value: 'invite', child: _MenuRow(icon: Icons.link_rounded, label: 'Invite link')),
                    PopupMenuItem(value: 'delete', child: _MenuRow(icon: Icons.delete_outline_rounded, label: 'Delete channel', danger: true)),
                  ],
                ],
              ),
          ],
        ),
      ),
    );
  }
}

class _MenuRow extends StatelessWidget {
  final IconData icon;
  final String label;
  final bool danger;
  const _MenuRow({required this.icon, required this.label, this.danger = false});
  @override
  Widget build(BuildContext context) {
    final c = danger ? Tg.destructive : Tg.title;
    return Row(children: [
      Icon(icon, size: 20, color: danger ? Tg.destructive : Tg.accent),
      const SizedBox(width: 12),
      Text(label, style: tgText(15, color: c, letterSpacing: 0)),
    ]);
  }
}

/// Channel avatar — the uploaded photo, or a gradient title initial.
class _ChannelAvatar extends ConsumerWidget {
  final Channel channel;
  final int version;
  final double size;
  const _ChannelAvatar({required this.channel, required this.version, this.size = 38});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    if (!channel.hasAvatar) {
      return TgAvatar(label: channel.title.isNotEmpty ? channel.title : '#', size: size);
    }
    return ClipOval(
      child: CachedNetworkImage(
        imageUrl: '${ref.read(apiClientProvider).channelAvatarUrl(channel.id)}?v=${channel.avatarVersion ?? ''}',
        width: size,
        height: size,
        fit: BoxFit.cover,
        errorWidget: (_, _, _) => TgAvatar(label: channel.title, size: size),
      ),
    );
  }
}

/// The "Channel created" system chip shown on an empty channel (Telegram-style).
class _EmptyState extends StatelessWidget {
  final bool isAdmin;
  const _EmptyState({required this.isAdmin});
  @override
  Widget build(BuildContext context) {
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 7),
            decoration: BoxDecoration(color: const Color(0x33000000), borderRadius: BorderRadius.circular(14)),
            child: Text('Channel created', style: tgText(13, color: Colors.white, letterSpacing: 0)),
          ),
          if (isAdmin) ...[
            const SizedBox(height: 14),
            Text('Post your first update below', style: tgText(14, color: const Color(0xB3000000), letterSpacing: 0)),
          ],
        ],
      ),
    );
  }
}

class _PostCard extends StatelessWidget {
  final ChannelPost post;
  final String channelId;
  final Map<String, String> headers;
  final ApiClient api;
  final ValueChanged<String> onReactTap;
  final VoidCallback onAddReaction;
  final bool isAdmin;
  final VoidCallback onShare;
  final VoidCallback onTogglePin;
  final void Function(int option) onVote;
  const _PostCard({
    required this.post,
    required this.channelId,
    required this.headers,
    required this.api,
    required this.onReactTap,
    required this.onAddReaction,
    required this.isAdmin,
    required this.onShare,
    required this.onTogglePin,
    required this.onVote,
  });

  @override
  Widget build(BuildContext context) {
    final att = post.firstAttachment;
    return GestureDetector(
      onLongPress: isAdmin ? onTogglePin : null,
      child: Container(
        margin: const EdgeInsets.fromLTRB(8, 4, 44, 4),
        decoration: BoxDecoration(
          color: Tg.incoming,
          borderRadius: BorderRadius.circular(14),
          boxShadow: const [BoxShadow(color: Color(0x14000000), blurRadius: 1.5, offset: Offset(0, 1))],
        ),
        clipBehavior: Clip.antiAlias,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (post.pinned)
              Padding(
                padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
                child: Row(children: [
                  const Icon(Icons.push_pin_rounded, size: 13, color: Tg.accent),
                  const SizedBox(width: 4),
                  Text('Pinned', style: tgText(12, color: Tg.accent, weight: FontWeight.w600, letterSpacing: 0)),
                ]),
              ),
            if (post.kind == 'location' || post.kind == 'poll' || post.kind == 'contact')
              RichCard(kind: post.kind, meta: post.meta, poll: post.poll, onVote: onVote)
            else ...[
              if (post.isAlbum)
                Padding(
                  padding: const EdgeInsets.fromLTRB(6, 6, 6, 0),
                  child: AlbumGrid(
                    attachments: post.attachments,
                    urlFor: (fid) => api.channelFileUrl(channelId, fid),
                    headers: headers,
                    maxWidth: MediaQuery.of(context).size.width - 8 - 44 - 12,
                    fileChipBuilder: _chip,
                  ),
                )
              else if (att != null)
                Padding(padding: const EdgeInsets.fromLTRB(6, 6, 6, 0), child: _attachment(context, att)),
              if (post.body.isNotEmpty)
                Padding(
                  padding: EdgeInsets.fromLTRB(12, att != null ? 8 : 10, 12, 0),
                  child: Text(post.body, style: tgText(15.5, color: Tg.bubbleText, height: 1.3, letterSpacing: 0)),
                ),
            ],
            if (post.reactions.isNotEmpty)
              Padding(padding: const EdgeInsets.fromLTRB(12, 8, 12, 0), child: _reactionRow()),
            // Meta row: views · share · add reaction
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 8, 8, 8),
              child: Row(
                children: [
                  const Icon(Icons.visibility_outlined, size: 15, color: Tg.incomingTime),
                  const SizedBox(width: 4),
                  Text('${post.views}', style: tgText(12.5, color: Tg.incomingTime, letterSpacing: 0)),
                  if (post.shares > 0) ...[
                    const SizedBox(width: 12),
                    const Icon(Icons.reply_rounded, size: 15, color: Tg.incomingTime),
                    const SizedBox(width: 4),
                    Text('${post.shares}', style: tgText(12.5, color: Tg.incomingTime, letterSpacing: 0)),
                  ],
                  const Spacer(),
                  _iconBtn(Icons.add_reaction_outlined, onAddReaction),
                  _iconBtn(Icons.reply_rounded, onShare),
                ],
              ),
            ),
            // "Leave a comment" full-width row (Telegram-style).
            InkWell(
              onTap: () => Navigator.of(context).push(MaterialPageRoute(
                builder: (_) => PostCommentsScreen(channelId: channelId, postId: post.id, isAdmin: isAdmin),
              )),
              child: Container(
                width: double.infinity,
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 11),
                decoration: const BoxDecoration(border: Border(top: BorderSide(color: Tg.cellSeparator, width: 0.5))),
                child: Row(children: [
                  const Icon(Icons.mode_comment_outlined, size: 17, color: Tg.accent),
                  const SizedBox(width: 8),
                  Text(post.comments > 0 ? 'Comments' : 'Leave a comment',
                      style: tgText(14, color: Tg.accent, weight: FontWeight.w500, letterSpacing: 0)),
                  const Spacer(),
                  if (post.comments > 0)
                    Text('${post.comments}', style: tgText(13, color: Tg.subtitle, letterSpacing: 0)),
                  const Icon(Icons.chevron_right_rounded, size: 20, color: Tg.subtitle),
                ]),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _iconBtn(IconData icon, VoidCallback onTap) => InkResponse(
        onTap: onTap,
        radius: 20,
        child: Padding(padding: const EdgeInsets.all(4), child: Icon(icon, size: 19, color: Tg.icon)),
      );

  Widget _reactionRow() {
    return Wrap(
      spacing: 6,
      runSpacing: 6,
      crossAxisAlignment: WrapCrossAlignment.center,
      children: [
        ...post.reactions.map((r) => GestureDetector(
              onTap: () => onReactTap(r.emoji),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                decoration: BoxDecoration(
                  color: r.reacted ? Tg.accent.withValues(alpha: 0.12) : Tg.searchBg,
                  borderRadius: BorderRadius.circular(14),
                  border: Border.all(color: r.reacted ? Tg.accent : Colors.transparent),
                ),
                child: Text('${r.emoji} ${r.count}',
                    style: tgText(13, color: r.reacted ? Tg.accent : Tg.subtitle, weight: FontWeight.w500, letterSpacing: 0)),
              ),
            )),
      ],
    );
  }

  Widget _attachment(BuildContext context, Attachment att) {
    final url = api.channelFileUrl(channelId, att.id);
    Widget child;
    if (att.isImage) {
      child = ClipRRect(
        borderRadius: BorderRadius.circular(10),
        child: CachedNetworkImage(
          imageUrl: url,
          httpHeaders: headers,
          fit: BoxFit.cover,
          placeholder: (_, _) => Container(height: 160, color: Colors.black12, child: const Center(child: CircularProgressIndicator(strokeWidth: 2))),
          errorWidget: (_, _, _) => _chip(att),
        ),
      );
    } else if (att.kind == FileKind.video) {
      child = _videoCard(att);
    } else {
      child = _chip(att);
    }
    return GestureDetector(
      onTap: () => openAttachment(context, url: url, headers: headers, att: att),
      child: child,
    );
  }

  Widget _videoCard(Attachment att) => ClipRRect(
        borderRadius: BorderRadius.circular(10),
        child: Container(
          height: 170,
          color: Colors.black,
          alignment: Alignment.center,
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              const Icon(Icons.play_circle_fill_rounded, color: Colors.white, size: 52),
              const SizedBox(height: 8),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16),
                child: Text(att.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(13, color: Colors.white70, letterSpacing: 0)),
              ),
            ],
          ),
        ),
      );

  Widget _chip(Attachment att) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
        decoration: BoxDecoration(color: Tg.searchBg, borderRadius: BorderRadius.circular(10)),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          const Icon(Icons.insert_drive_file_rounded, size: 22, color: Tg.accent),
          const SizedBox(width: 8),
          Flexible(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(att.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(15, color: Tg.bubbleText, letterSpacing: 0)),
                Text(formatBytes(att.sizeBytes), style: tgText(12.5, color: Tg.subtitle, letterSpacing: 0)),
              ],
            ),
          ),
        ]),
      );

  // ── Rich post types (location · poll · contact) ──────────────────────────
}

/// Bottom "Join Channel" bar for public channels the viewer hasn't subscribed to.
class _JoinBar extends StatelessWidget {
  final bool busy;
  final VoidCallback onJoin;
  const _JoinBar({required this.busy, required this.onJoin});
  @override
  Widget build(BuildContext context) {
    return Container(
      color: Tg.barBg,
      padding: EdgeInsets.fromLTRB(0, 0, 0, MediaQuery.of(context).viewPadding.bottom),
      child: SizedBox(
        height: 50,
        child: InkWell(
          onTap: busy ? null : onJoin,
          child: Center(
            child: busy
                ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2, color: Tg.accent))
                : Text('JOIN CHANNEL', style: tgText(15, color: Tg.accent, weight: FontWeight.w600, letterSpacing: 0.3)),
          ),
        ),
      ),
    );
  }
}


class _Composer extends StatefulWidget {
  final TextEditingController controller;
  final bool posting;
  final bool attaching;
  final VoidCallback onPost;
  final VoidCallback onAttach;
  final VoidCallback onCamera;
  const _Composer({
    required this.controller,
    required this.posting,
    required this.attaching,
    required this.onPost,
    required this.onAttach,
    required this.onCamera,
  });

  @override
  State<_Composer> createState() => _ComposerState();
}

class _ComposerState extends State<_Composer> {
  @override
  void initState() {
    super.initState();
    widget.controller.addListener(_onText);
  }

  @override
  void dispose() {
    widget.controller.removeListener(_onText);
    super.dispose();
  }

  void _onText() => setState(() {});

  @override
  Widget build(BuildContext context) {
    final hasText = widget.controller.text.trim().isNotEmpty;
    return Container(
      padding: EdgeInsets.fromLTRB(6, 6, 8, MediaQuery.of(context).viewPadding.bottom + 6),
      decoration: const BoxDecoration(color: Tg.barBg, border: Border(top: BorderSide(color: Tg.barHairline, width: 0.5))),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          IconButton(
            onPressed: widget.attaching ? null : widget.onAttach,
            icon: widget.attaching
                ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2, color: Tg.accent))
                : const Icon(Icons.attach_file_rounded, color: Tg.icon),
          ),
          Expanded(
            child: Container(
              constraints: const BoxConstraints(minHeight: 40),
              decoration: BoxDecoration(color: Tg.fieldBg, borderRadius: BorderRadius.circular(20), border: Border.all(color: Tg.fieldBorder, width: 0.5)),
              padding: const EdgeInsets.symmetric(horizontal: 14),
              alignment: Alignment.centerLeft,
              child: TextField(
                controller: widget.controller,
                minLines: 1,
                maxLines: 4,
                style: tgText(16, color: Tg.bubbleText, letterSpacing: 0),
                cursorColor: Tg.accent,
                decoration: InputDecoration(
                  isDense: true,
                  hintText: 'Broadcast a post',
                  hintStyle: tgText(16, color: Tg.placeholder, letterSpacing: 0),
                  border: InputBorder.none,
                ),
              ),
            ),
          ),
          const SizedBox(width: 6),
          // Empty field → quick camera (Telegram-style); typing → send.
          hasText || widget.posting
              ? GestureDetector(
                  onTap: widget.onPost,
                  child: Container(
                    width: 42,
                    height: 42,
                    decoration: const BoxDecoration(shape: BoxShape.circle, color: Tg.accent),
                    child: widget.posting
                        ? const Padding(padding: EdgeInsets.all(12), child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                        : const Icon(Icons.send_rounded, color: Colors.white, size: 20),
                  ),
                )
              : IconButton(
                  onPressed: widget.onCamera,
                  icon: const Icon(Icons.photo_camera_rounded, color: Tg.icon),
                ),
        ],
      ),
    );
  }
}
