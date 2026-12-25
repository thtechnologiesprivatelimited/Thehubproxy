import 'dart:async';
import 'dart:io';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';

import '../../core/api_client.dart';
import '../billing/pricing_screen.dart';
import '../home/home_widgets.dart';
import '../../ads/ads_manager.dart';
import '../../core/models.dart';
import '../../core/session.dart';
import '../download/save_to_device.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import 'album_grid.dart';
import 'attach_sheet.dart';
import 'attachment_open.dart';
import 'channel_info_screen.dart';
import 'channel_search_screen.dart';
import 'chat_upload_manager.dart';
import 'location_picker.dart';
import 'message_context_menu.dart';
import 'share_sheet.dart';
import 'pending_upload.dart';
import 'post_comments_screen.dart';
import 'selection_bar.dart';
import 'realtime.dart';
import 'rich_card.dart';
import 'rich_compose.dart';
import 'scheduled_posts_screen.dart';
import 'linkify.dart';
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
  StreamSubscription<Delivered>? _uploadSub; // app-scoped upload deliveries for this channel
  // Multi-select mode: ids of selected posts (empty ⇒ not selecting).
  final Set<String> _selectedPosts = {};
  bool get _selectingPosts => _selectedPosts.isNotEmpty;
  final Set<String> _ids = {};
  StreamSubscription<Map<String, dynamic>>? _sub;
  Channel? _channel;
  bool _loading = true;
  bool _posting = false;
  int _photoVersion = 0; // cache-bust avatar/banner after an upload
  bool _busySub = false;
  bool _attaching = false;
  Map<String, String> _authHeaders = const {};


  // Ad ~30s after opening a chat/channel, re-armed every time you enter one.
  // Uses its own 30s spacing so coming back to a chat can show one again.
  Timer? _dwellAd;
  void _startDwellAd() {
    _dwellAd?.cancel();
    _dwellAd = Timer(const Duration(seconds: 30), () {
      if (mounted) {
        AdsManager.instance.maybeShowInterstitial(minGap: const Duration(seconds: 30));
      }
    });
  }

  @override
  void initState() {
    super.initState();
    _startDwellAd();
    ref.read(apiClientProvider).authHeaders().then((h) {
      if (mounted) setState(() => _authHeaders = h);
    });
    _load();
    _sub = ref.read(realtimeProvider).events.listen(_onRealtime);
    // Uploads run in the app-scoped manager so leaving the channel doesn't
    // cancel them; append the posted item when one lands (dedup on reload).
    _uploadSub = ref.read(chatUploadManagerProvider.notifier).delivered.listen((e) {
      if (e.targetId == widget.channelId && e.posted is ChannelPost) _append([e.posted as ChannelPost]);
    });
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
        await _sendAlbum(res.files, res.caption, res.asFile);
      case AttachAction.location:
        await _shareLocation();
      case AttachAction.poll:
        await _createPoll();
      case AttachAction.contact:
        await _shareContact();
    }
  }

  /// Uploads the picked files and publishes them as one album post.
  Future<void> _sendAlbum(List<File> files, [String caption = '', bool asFile = false]) async {
    if (files.isEmpty) return;
    // Hand off to the app-scoped manager so the upload + post survive leaving
    // the channel and resume after an app kill. The card and posted item come
    // back through the manager. `as_file` marks a File-tab send.
    ref.read(chatUploadManagerProvider.notifier).enqueue(
          targetId: widget.channelId,
          isChannel: true,
          files: files,
          caption: caption,
          asFile: asFile,
        );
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

  /// Telegram-style location sheet (map pin + venues). Channels post static
  /// locations only — live location stays a chat/group feature.
  Future<void> _shareLocation() async {
    final pick = await showLocationPicker(context, allowLive: false);
    if (pick == null || !mounted) return;
    await _postRich('location', {
      'lat': pick.lat,
      'lng': pick.lng,
      if (pick.address != null) 'address': pick.address,
      if (pick.title != null) 'title': pick.title,
    });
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
      if (!mounted) return;
      await showShareSheet(context, text: url, subject: 'Join ${_channel?.title ?? 'my channel'} on ByteBox');
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not create invite link')));
    }
  }

  /// Copies a shareable link for the post "Copy Link" action. Public channels
  /// use their public URL; private channels mint an invite link so Copy Link
  /// always works.
  Future<void> _copyPostLink() async {
    final ch = _channel;
    final messenger = ScaffoldMessenger.of(context);
    try {
      final String link;
      if (ch != null && ch.isPublic && ch.handle != null && ch.handle!.isNotEmpty) {
        link = 'https://byteboxapp.com/${ch.handle}';
      } else {
        link = await ref.read(apiClientProvider).createChannelInvite(widget.channelId);
      }
      await Clipboard.setData(ClipboardData(text: link));
      messenger.showSnackBar(const SnackBar(content: Text('Link copied')));
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not copy link')));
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
      if (!mounted) return;
      final att = post.firstAttachment;
      if (att != null) {
        // Share the actual file into the chosen chats/channels (not just text).
        await showShareSheet(context, fileId: att.id, fileName: att.name);
      } else {
        final text = post.body.isNotEmpty ? '${post.body}\n\n— via ByteBox' : 'Shared from ByteBox';
        await showShareSheet(context, text: text);
      }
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

  // ── Multi-select ─────────────────────────────────────────────────────────────
  void _togglePostSelect(String id) => setState(() {
        if (!_selectedPosts.remove(id)) _selectedPosts.add(id);
      });

  void _copySelectedPosts() {
    final text = _posts
        .where((p) => _selectedPosts.contains(p.id) && p.body.isNotEmpty)
        .map((p) => p.body)
        .join('\n');
    Clipboard.setData(ClipboardData(text: text));
    setState(_selectedPosts.clear);
    if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Copied')));
  }

  Future<void> _deleteSelectedPosts() async {
    final n = _selectedPosts.length;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: Colors.white,
        title: Text('Delete $n ${n == 1 ? 'post' : 'posts'}?',
            style: tgText(17, color: Tg.title, weight: FontWeight.w600, letterSpacing: 0)),
        content: Text('This removes them for everyone. This can\'t be undone.',
            style: tgText(14, color: Tg.subtitle, letterSpacing: 0)),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text('Cancel', style: tgText(15, color: Tg.accent, letterSpacing: 0))),
          TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text('Delete', style: tgText(15, color: Tg.destructive, weight: FontWeight.w600, letterSpacing: 0))),
        ],
      ),
    );
    if (confirmed != true) return;
    final ids = _selectedPosts.toList();
    setState(_selectedPosts.clear);
    final api = ref.read(apiClientProvider);
    for (final id in ids) {
      try {
        await api.deleteChannelPost(widget.channelId, id);
        if (mounted) setState(() => _posts.removeWhere((p) => p.id == id));
      } catch (_) {/* skip ones we can't delete */}
    }
  }

  Future<void> _deletePost(ChannelPost post) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: Colors.white,
        title: Text('Delete post?', style: tgText(17, color: Tg.title, weight: FontWeight.w600, letterSpacing: 0)),
        content: Text('This removes the post for everyone. This can\'t be undone.', style: tgText(14, color: Tg.subtitle, letterSpacing: 0)),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text('Cancel', style: tgText(15, color: Tg.accent, letterSpacing: 0))),
          TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text('Delete', style: tgText(15, color: Tg.destructive, weight: FontWeight.w600, letterSpacing: 0))),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    final messenger = ScaffoldMessenger.of(context);
    try {
      await ref.read(apiClientProvider).deleteChannelPost(widget.channelId, post.id);
      if (mounted) setState(() => _posts.removeWhere((p) => p.id == post.id));
      messenger.showSnackBar(const SnackBar(content: Text('Post deleted')));
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not delete post')));
    }
  }

  Future<void> _editPost(ChannelPost post) async {
    final controller = TextEditingController(text: post.body);
    final newBody = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: Colors.white,
        title: Text('Edit post', style: tgText(17, color: Tg.title, weight: FontWeight.w600, letterSpacing: 0)),
        content: TextField(
          controller: controller,
          autofocus: true,
          maxLines: null,
          style: tgText(16, color: Tg.title, letterSpacing: 0),
          decoration: const InputDecoration(hintText: 'Edit your post'),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: Text('Cancel', style: tgText(15, color: Tg.accent, letterSpacing: 0))),
          TextButton(onPressed: () => Navigator.pop(ctx, controller.text), child: Text('Save', style: tgText(15, color: Tg.accent, weight: FontWeight.w600, letterSpacing: 0))),
        ],
      ),
    );
    if (newBody == null || !mounted) return;
    final trimmed = newBody.trim();
    if (trimmed.isEmpty || trimmed == post.body) return;
    final messenger = ScaffoldMessenger.of(context);
    try {
      await ref.read(apiClientProvider).editChannelPost(widget.channelId, post.id, trimmed);
      if (mounted) {
        setState(() {
          final i = _posts.indexWhere((p) => p.id == post.id);
          if (i >= 0) _posts[i] = _posts[i].copyWith(body: trimmed);
        });
      }
      messenger.showSnackBar(const SnackBar(content: Text('Post updated')));
    } catch (e) {
      // Server surfaces "posts can only be edited within 15 minutes…" on 403.
      messenger.showSnackBar(SnackBar(content: Text(apiErrorMessage(e, fallback: 'Could not edit post'))));
    }
  }


  /// Every [_promoEvery] messages, surface the Premium banner inline (free users
  /// only) — the same card the Home tab shows, so upgrade is discoverable from
  /// inside long conversations.
  static const _promoEvery = 35;
  Widget _promo(int i, Widget child) {
    final premium = ref.read(sessionProvider).user?.isPremium ?? false;
    if (premium || i == 0 || i % _promoEvery != 0) return child;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(8, 6, 8, 10),
          child: PremiumBanner(
            onTap: () => Navigator.of(context).push(
              MaterialPageRoute(builder: (_) => const PricingScreen(source: 'chat_inline_banner')),
            ),
          ),
        ),
        child,
      ],
    );
  }

  @override
  void dispose() {
    _dwellAd?.cancel();
    _sub?.cancel();
    _uploadSub?.cancel();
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
    // Optimistic upload cards for this channel, owned by the app-scoped manager.
    final uploads = ref.watch(chatUploadManagerProvider).where((j) => j.targetId == widget.channelId).toList();

    return Scaffold(
      backgroundColor: Tg.wallpaperTop,
      appBar: _selectingPosts
          ? SelectionAppBar(
              count: _selectedPosts.length,
              onClose: () => setState(_selectedPosts.clear),
              actions: [
                selectionAction(Icons.copy_rounded, 'Copy', _copySelectedPosts),
                if (isAdmin) selectionAction(Icons.delete_outline_rounded, 'Delete', _deleteSelectedPosts, color: Tg.destructive),
              ],
            )
          : _ChannelBar(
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
      body: PopScope(
        canPop: !_selectingPosts,
        onPopInvokedWithResult: (didPop, _) {
          if (!didPop && _selectingPosts) setState(_selectedPosts.clear);
        },
        child: TgWallpaper(
        child: Column(
          children: [
            Expanded(
              child: _loading
                  ? Center(child: CircularProgressIndicator(color: Tg.accent))
                  : (_posts.isEmpty && uploads.isEmpty)
                      ? _EmptyState(isAdmin: isAdmin)
                      : ListView.builder(
                          controller: _scroll,
                          padding: const EdgeInsets.symmetric(vertical: 10),
                          itemCount: _posts.length + uploads.length,
                          itemBuilder: (_, i) {
                            if (i >= _posts.length) {
                              final job = uploads[i - _posts.length];
                              return PendingAlbumCard(
                                upload: job.pending,
                                asFile: job.asFile,
                                onCancel: () => ref.read(chatUploadManagerProvider.notifier).cancel(job.id),
                                onCancelFile: (i) => ref.read(chatUploadManagerProvider.notifier).cancelFile(job.id, i),
                                onRetry: () => ref.read(chatUploadManagerProvider.notifier).retry(job.id),
                              );
                            }
                            return _promo(i, _PostCard(
                            post: _posts[i],
                            channelId: widget.channelId,
                            headers: _authHeaders,
                            api: ref.read(apiClientProvider),
                            isAdmin: isAdmin,
                            restrictSharing: _channel?.restrictSharing ?? false,
                            onCopyLink: _copyPostLink,
                            onReactTap: (emoji) => _reactPost(_posts[i], emoji),
                            onAddReaction: () => _pickReaction(_posts[i]),
                            onShare: () => _sharePost(_posts[i]),
                            onTogglePin: () => _togglePin(_posts[i]),
                            onDelete: () => _deletePost(_posts[i]),
                            onEdit: () => _editPost(_posts[i]),
                            onVote: (opt) => _votePoll(_posts[i], opt),
                            onSelect: () => setState(() => _selectedPosts.add(_posts[i].id)),
                            selecting: _selectingPosts,
                            selected: _selectedPosts.contains(_posts[i].id),
                            onToggleSelect: () => _togglePostSelect(_posts[i].id),
                            ));
                          },
                        ),
            ),
            if (isAdmin)
              _Composer(controller: _input, posting: _posting, attaching: _attaching, onPost: _post, onAttach: _attachMenu, onCamera: _quickCamera)
            else if (canSubscribe)
              _JoinBar(busy: _busySub, onJoin: _subscribe),
          ],
        ),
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
      decoration: BoxDecoration(
        color: Tg.barBg,
        border: Border(bottom: BorderSide(color: Tg.barHairline, width: 0.5)),
      ),
      child: SizedBox(
        height: 56,
        child: Row(
          children: [
            IconButton(icon: Icon(Icons.arrow_back, color: Tg.title, size: 24), onPressed: onBack),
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
            IconButton(icon: Icon(Icons.search, color: Tg.title, size: 23), onPressed: onSearch),
            if (isAdmin || canMute)
              PopupMenuButton<String>(
                icon: Icon(Icons.more_vert, color: Tg.title, size: 23),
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
  final bool restrictSharing; // Restrict-Saving flag: subscribers can't save/share media
  final VoidCallback onCopyLink; // copies the channel link (parent builds public/invite URL)
  final VoidCallback onShare;
  final VoidCallback onTogglePin;
  final VoidCallback onDelete;
  final VoidCallback onEdit;
  final void Function(int option) onVote;
  final VoidCallback onSelect;
  final bool selecting;
  final bool selected;
  final VoidCallback onToggleSelect;
  const _PostCard({
    required this.post,
    required this.channelId,
    required this.headers,
    required this.api,
    required this.onReactTap,
    required this.onAddReaction,
    required this.isAdmin,
    required this.restrictSharing,
    required this.onCopyLink,
    required this.onShare,
    required this.onTogglePin,
    required this.onDelete,
    required this.onEdit,
    required this.onVote,
    required this.onSelect,
    required this.selecting,
    required this.selected,
    required this.onToggleSelect,
  });

  // Whether this post is still within its 15-minute edit window.
  bool get _canEdit {
    final ts = post.createdAt;
    if (ts == null) return false;
    final dt = DateTime.tryParse(ts);
    if (dt == null) return false;
    return DateTime.now().toUtc().difference(dt.toUtc()).inMinutes < 15;
  }

  // Long-press menu — the same Telegram-style popup (reactions pill + card) as
  // chats. Copy/Copy Link/Download are for everyone; Edit (≤15 min), Pin, and
  // Delete are admin-only.
  Future<void> _menu(BuildContext context, Offset anchor) async {
    final messenger = ScaffoldMessenger.of(context);
    final hasBody = post.body.trim().isNotEmpty;
    final att = post.firstAttachment;
    final reacted = {for (final r in post.reactions) if (r.reacted) r.emoji};
    // Restrict Saving Content: subscribers lose copy/download; admins are exempt.
    final blockSave = restrictSharing && !isAdmin;
    final actions = <MsgMenuAction>[
      if (hasBody && !blockSave) const MsgMenuAction('copy', Icons.copy_rounded, 'Copy text'),
      const MsgMenuAction('copylink', Icons.link_rounded, 'Copy Link'),
      if (att != null && !blockSave) const MsgMenuAction('download', Icons.download_rounded, 'Download'),
      if (isAdmin && hasBody && _canEdit) const MsgMenuAction('edit', Icons.edit_outlined, 'Edit'),
      if (isAdmin) MsgMenuAction('pin', post.pinned ? Icons.push_pin_outlined : Icons.push_pin_rounded, post.pinned ? 'Unpin' : 'Pin'),
      const MsgMenuAction('select', Icons.check_circle_outline_rounded, 'Select'),
      if (isAdmin) const MsgMenuAction('delete', Icons.delete_outline_rounded, 'Delete', danger: true),
    ];
    final action = await showMessageContextMenu(context, anchor: anchor, mine: false, actions: actions, reacted: reacted);
    if (action == null || !context.mounted) return;
    if (action.startsWith('react:')) {
      onReactTap(action.substring(6));
      return;
    }
    switch (action) {
      case 'more':
        onAddReaction();
      case 'copy':
        await Clipboard.setData(ClipboardData(text: post.body));
        messenger.showSnackBar(const SnackBar(content: Text('Copied')));
      case 'copylink':
        onCopyLink();
      case 'download':
        if (att != null) {
          saveAttachmentToDevice(context,
              fileId: att.id, url: api.channelFileUrl(channelId, att.id, download: true), name: att.name, sizeBytes: att.sizeBytes, kind: att.kind);
        }
      case 'edit':
        onEdit();
      case 'pin':
        onTogglePin();
      case 'select':
        onSelect();
      case 'delete':
        onDelete();
    }
  }

  @override
  Widget build(BuildContext context) {
    final att = post.firstAttachment;
    final hasMenu = isAdmin || post.body.trim().isNotEmpty || att != null;
    final card = GestureDetector(
      onLongPressStart: (selecting || !hasMenu) ? null : (d) => _menu(context, d.globalPosition),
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
                  Icon(Icons.push_pin_rounded, size: 13, color: Tg.accent),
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
                  child: GestureDetector(
                    onLongPressStart: (d) => _menu(context, d.globalPosition), // long-press album → options
                    child: AlbumGrid(
                      attachments: post.attachments,
                      urlFor: (fid) => api.channelFileUrl(channelId, fid),
                      posterFor: (fid) => api.channelPosterUrl(channelId, fid),
                      api: api,
                      headers: headers,
                      maxWidth: MediaQuery.of(context).size.width - 8 - 44 - 12,
                      fileChipBuilder: _chip,
                      asFile: post.meta?['as_file'] == true,
                      mine: isAdmin,
                    ),
                  ),
                )
              else if (att != null)
                Padding(padding: const EdgeInsets.fromLTRB(6, 6, 6, 0), child: _attachment(context, att)),
              if (post.body.isNotEmpty)
                Padding(
                  padding: EdgeInsets.fromLTRB(12, att != null ? 8 : 10, 12, 0),
                  child: Text.rich(TextSpan(children: linkifySpans(post.body, tgText(15.5, color: Tg.bubbleText, height: 1.3, letterSpacing: 0)))),
                ),
            ],
            if (post.reactions.isNotEmpty)
              Padding(padding: const EdgeInsets.fromLTRB(12, 8, 12, 0), child: _reactionRow()),
            // Meta row: views · share · add reaction
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 8, 8, 8),
              child: Row(
                children: [
                  Icon(Icons.visibility_outlined, size: 15, color: Tg.incomingTime),
                  const SizedBox(width: 4),
                  Text('${post.views}', style: tgText(12.5, color: Tg.incomingTime, letterSpacing: 0)),
                  if (post.shares > 0) ...[
                    const SizedBox(width: 12),
                    Icon(Icons.reply_rounded, size: 15, color: Tg.incomingTime),
                    const SizedBox(width: 4),
                    Text('${post.shares}', style: tgText(12.5, color: Tg.incomingTime, letterSpacing: 0)),
                  ],
                  const Spacer(),
                  _iconBtn(Icons.add_reaction_outlined, onAddReaction),
                  if (!(restrictSharing && !isAdmin)) _iconBtn(Icons.reply_rounded, onShare),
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
                decoration: BoxDecoration(border: Border(top: BorderSide(color: Tg.cellSeparator, width: 0.5))),
                child: Row(children: [
                  Icon(Icons.mode_comment_outlined, size: 17, color: Tg.accent),
                  const SizedBox(width: 8),
                  Text(post.comments > 0 ? 'Comments' : 'Leave a comment',
                      style: tgText(14, color: Tg.accent, weight: FontWeight.w500, letterSpacing: 0)),
                  const Spacer(),
                  if (post.comments > 0)
                    Text('${post.comments}', style: tgText(13, color: Tg.subtitle, letterSpacing: 0)),
                  Icon(Icons.chevron_right_rounded, size: 20, color: Tg.subtitle),
                ]),
              ),
            ),
          ],
        ),
      ),
    );
    if (!selecting) return card;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onToggleSelect,
      child: Container(
        color: selected ? Tg.accent.withValues(alpha: 0.10) : null,
        child: Row(
          children: [
            Padding(
              padding: const EdgeInsets.only(left: 8),
              child: Icon(selected ? Icons.check_circle_rounded : Icons.radio_button_unchecked_rounded,
                  color: selected ? Tg.accent : Tg.muteGray, size: 22),
            ),
            Expanded(child: IgnorePointer(child: card)),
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
      // Video sent "as a file" → Telegram document card with a poster thumbnail.
      if (post.meta?['as_file'] == true) {
        return videoFileCard(
          att: att,
          posterUrl: api.channelPosterUrl(channelId, att.id),
          api: api,
          mine: isAdmin,
          onTap: () => openAttachment(context, url: url, headers: headers, att: att, api: api),
          onDownload: isAdmin ? null : () => saveAttachmentToDevice(context, fileId: att.id, url: api.channelFileUrl(channelId, att.id, download: true), name: att.name, sizeBytes: att.sizeBytes, kind: att.kind),
        );
      }
      child = _videoCard(att);
    } else {
      child = _chip(att);
    }
    return GestureDetector(
      onTap: () => openAttachment(context, url: url, headers: headers, att: att, api: api),
      onLongPressStart: (d) => _menu(context, d.globalPosition), // long-press media → same options menu
      child: child,
    );
  }

  // Video post: the transcode-worker poster with a play badge (falls back to a
  // dark tile until the poster is ready). Tap opens the in-app player.
  Widget _videoCard(Attachment att) => ClipRRect(
        borderRadius: BorderRadius.circular(10),
        child: Stack(
          alignment: Alignment.center,
          children: [
            VideoPoster(
              url: api.channelPosterUrl(channelId, att.id),
              api: api,
              height: 200,
              width: double.infinity,
              fallback: videoPosterFallback(height: 200, iconSize: 44),
            ),
            videoPlayBadge(),
          ],
        ),
      );

  // Telegram-style file card: rounded thumbnail + download glyph, title, size·EXT.
  Widget _chip(Attachment att) {
    final ext = att.name.contains('.') ? att.name.split('.').last.toUpperCase() : '';
    final subtitle = [formatBytes(att.sizeBytes), if (ext.isNotEmpty && ext.length <= 5) ext].join('  ·  ');
    final grad = Tg.avatarGradient(att.name);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 9),
      decoration: BoxDecoration(color: Tg.searchBg, borderRadius: BorderRadius.circular(12)),
      child: Row(mainAxisSize: MainAxisSize.min, children: [
        Stack(alignment: Alignment.center, children: [
          Container(
            width: 46,
            height: 46,
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(12),
              gradient: LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: grad),
            ),
            child: Icon(_attKindIcon(att.kind), size: 23, color: Colors.white),
          ),
          if (att.kind != FileKind.video)
            Container(
              width: 22,
              height: 22,
              decoration: BoxDecoration(color: Colors.black.withValues(alpha: 0.28), shape: BoxShape.circle),
              child: const Icon(Icons.arrow_downward_rounded, size: 15, color: Colors.white),
            ),
        ]),
        const SizedBox(width: 10),
        Flexible(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(att.name, maxLines: 2, overflow: TextOverflow.ellipsis, style: tgText(14.5, color: Tg.bubbleText, weight: FontWeight.w600, letterSpacing: 0)),
              const SizedBox(height: 3),
              Text(subtitle, style: tgText(12.5, color: Tg.subtitle, letterSpacing: 0)),
            ],
          ),
        ),
      ]),
    );
  }

  IconData _attKindIcon(FileKind k) => switch (k) {
        FileKind.video => Icons.play_arrow_rounded,
        FileKind.audio => Icons.music_note_rounded,
        FileKind.doc => Icons.description_rounded,
        FileKind.archive => Icons.folder_zip_rounded,
        FileKind.app => Icons.android_rounded,
        _ => Icons.insert_drive_file_rounded,
      };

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
                ? SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2, color: Tg.accent))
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
      decoration: BoxDecoration(color: Tg.barBg, border: Border(top: BorderSide(color: Tg.barHairline, width: 0.5))),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          IconButton(
            onPressed: widget.attaching ? null : widget.onAttach,
            icon: widget.attaching
                ? SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2, color: Tg.accent))
                : Icon(Icons.attach_file_rounded, color: Tg.icon),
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
                    decoration: BoxDecoration(shape: BoxShape.circle, color: Tg.accent),
                    child: widget.posting
                        ? const Padding(padding: EdgeInsets.all(12), child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                        : const Icon(Icons.send_rounded, color: Colors.white, size: 20),
                  ),
                )
              : IconButton(
                  onPressed: widget.onCamera,
                  icon: Icon(Icons.photo_camera_rounded, color: Tg.icon),
                ),
        ],
      ),
    );
  }
}
