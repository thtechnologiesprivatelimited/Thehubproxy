import 'dart:async';
import 'dart:io';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:file_picker/file_picker.dart';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';

import '../../core/analytics.dart';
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
import 'emoji_text.dart';
import 'sticker_image.dart';
import 'sticker_sheet.dart';
import 'tg_dates.dart';
import 'tg_floating.dart';
import 'tg_theme.dart';
import '../notifications/push_ask.dart';

class ChannelViewScreen extends ConsumerStatefulWidget {
  final String channelId;

  /// Nikhil's deep link: when set (a `/channels/<id>/posts/<postId>`
  /// notification tap), the list opens scrolled to that post instead of the
  /// bottom, and flashes it.
  final String? focusPostId;
  const ChannelViewScreen({super.key, required this.channelId, this.focusPostId});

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

  // Which day is at the top of the list, reported while the reader scrolls.
  final _days = TgDayTracker();
  String _floatDay = '';
  bool _dayVisible = false;
  Timer? _dayHide;
  bool _posting = false;

  // Nikhil's deep-link focus: the post named by the notification tap that
  // opened this screen (null = normal open). Once landed on, the tint fades and
  // normal bottom-follow resumes.
  String? _focusPostId;
  final _focusKey = GlobalKey();
  bool _focusFlash = false;
  Timer? _focusTimer;
  int _photoVersion = 0; // cache-bust avatar/banner after an upload
  bool _busySub = false;
  bool _attaching = false;
  Map<String, String> _authHeaders = const {};


  // Ad ~90s into a channel, re-armed every time you enter one. The 30s spacing
  // override is gone: it let a second ad land 30s after the last one, so
  // hopping between chats meant an ad every half-minute. The global gap holds.
  Timer? _dwellAd;
  void _startDwellAd() {
    _dwellAd?.cancel();
    _dwellAd = Timer(const Duration(seconds: 90), () {
      if (mounted) {
        AdsManager.instance.maybeShowInterstitial(placement: 'channel_dwell');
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
        // The user is LOOKING at the channel as this post lands — keep the
        // read cursor at the head so the badge doesn't count it as unread.
        unawaited(ref.read(apiClientProvider).markChannelRead(widget.channelId).catchError((_) {}));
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

  /// The video to play AFTER [afterPostId], for the player's Up-Next hand-off.
  /// One video per post (the first), in feed order, wrapping around so the
  /// newest video still has a "next" — a channel is a loop the user can keep
  /// watching, and every hop re-runs the ad pre-roll. null when the channel
  /// has fewer than two videos.
  ({String url, Attachment att, String label, String postId})? _nextVideoAfter(
      String afterPostId) {
    final vids = <(ChannelPost, Attachment)>[];
    for (final p in _posts) {
      for (final a in p.attachments) {
        if (a.kind == FileKind.video) {
          vids.add((p, a));
          break;
        }
      }
    }
    if (vids.length < 2) return null;
    final cur = vids.indexWhere((e) => e.$1.id == afterPostId);
    if (cur < 0) return null;
    final nx = vids[(cur + 1) % vids.length];
    final body = nx.$1.body.trim();
    return (
      url: ref.read(apiClientProvider).channelFileUrl(widget.channelId, nx.$2.id),
      att: nx.$2,
      label: body.isNotEmpty ? body.split('\n').first : nx.$2.name,
      postId: nx.$1.id,
    );
  }

  /// Opens a channel video: the ad pre-roll runs, then the player opens with
  /// the Up-Next hand-off wired to the next video. Recursive — each "Play next"
  /// re-enters here, so the pre-roll fires on every hop. Uses the SCREEN's
  /// context (stable across the player being popped), never a post card's,
  /// which may be defunct by the time the video ends.
  void _openChannelVideo(String postId, Attachment att, String url) {
    if (!mounted) return;
    final screenCtx = context;
    void openNow() {
      if (!mounted) return;
      final next = _nextVideoAfter(postId);
      unawaited(openAttachment(
        screenCtx,
        url: url,
        headers: _authHeaders,
        att: att,
        api: ref.read(apiClientProvider),
        onPlayNext: next == null
            ? null
            : () => _openChannelVideo(next.postId, next.att, next.url),
        nextLabel: next?.label,
      ));
    }

    unawaited(AdsManager.instance
        .showVideoPreroll(placement: 'channel_preroll', onReady: openNow));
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

  /// Warm the newest posts' video posters the moment the list arrives.
  ///
  /// Each VideoPoster otherwise resolves its own presigned URL on mount, so a
  /// freshly opened channel shows dark tiles while N round trips queue up.
  /// Resolving here (the results are cached in ApiClient for 5h) takes that
  /// hop off the render path, and precacheImage pulls the bytes so the tile
  /// paints on first build. Newest-first and capped: those are the posts the
  /// user actually lands on, and warming 800 posts would be worse than not
  /// warming at all.
  void _warmPosters(List<ChannelPost> posts, BuildContext context) {
    final api = ref.read(apiClientProvider);
    // The response is already newest-first; reversing it warmed the OLDEST
    // posts, so the tiles the user actually lands on were never prefetched
    // (pre-ship review, 2026-08-14).
    final recent = posts.take(8);
    for (final p in recent) {
      for (final att in p.attachments) {
        if (att.kind != FileKind.video) continue;
        final url = api.channelPosterUrl(widget.channelId, att.id);
        unawaited(api.resolveScopedMediaCached(url).then((r) {
          if (!context.mounted) return;
          unawaited(precacheImage(
            CachedNetworkImageProvider(r.url,
                headers: r.headers, cacheKey: '$url#0'),
            context,
          ).catchError((_) {/* poster not transcoded yet — the tile retries */}));
        }).catchError((_) {/* resolve unavailable — the tile falls back */}));
      }
    }
  }

  Future<void> _load() async {
    final api = ref.read(apiClientProvider);
    try {
      _channel = await api.getChannel(widget.channelId);
      final posts = await api.listChannelPosts(widget.channelId);
      if (mounted) _warmPosters(posts, context);
      _append(posts.reversed.toList());
      // Opening the channel IS reading it: advance the read cursor so the
      // Channels-list unread badge clears. Fire-and-forget; the list screen
      // re-fetches on return (it invalidates myChannelsProvider after the pop).
      unawaited(api.markChannelRead(widget.channelId).catchError((_) {}));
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
        // A notification tap named a post → land on IT, not the bottom.
        if (_focusPostId != null && _posts.any((p) => p.id == _focusPostId)) {
          final ctx = _focusKey.currentContext;
          if (ctx != null) {
            Scrollable.ensureVisible(ctx,
                duration: const Duration(milliseconds: 250), alignment: 0.2);
            // Fade the tint after a beat, then resume normal behaviour for
            // any later appends.
            _focusTimer ??= Timer(const Duration(seconds: 2), () {
              if (mounted) {
                setState(() {
                  _focusFlash = false;
                  _focusPostId = null;
                });
              }
            });
            return;
          }
          // Post exists but its tile hasn't laid out yet (it is far up an
          // unbuilt list) — approximate by index so the next frame can anchor.
          final i = _posts.indexWhere((p) => p.id == _focusPostId);
          if (_scroll.hasClients && _posts.isNotEmpty) {
            _scroll.jumpTo(_scroll.position.maxScrollExtent * (i / _posts.length));
            WidgetsBinding.instance.addPostFrameCallback((_) {
              final c2 = _focusKey.currentContext;
              if (c2 != null) {
                Scrollable.ensureVisible(c2,
                    duration: const Duration(milliseconds: 200), alignment: 0.2);
              }
            });
            _focusTimer ??= Timer(const Duration(seconds: 3), () {
              if (mounted) {
                setState(() {
                  _focusFlash = false;
                  _focusPostId = null;
                });
              }
            });
            return;
          }
        }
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
      // The strongest measured retention lever: a second channel takes the
      // second-day return rate from 15.5% to 64.6%. Recording the total is what
      // makes that curve visible per acquisition source over time.
      final total = ref.read(myChannelsProvider).asData?.value.length ?? 0;
      ref.read(analyticsProvider).channelJoined('channel_view', total + 1);
      // Best moment in the app to ask for notifications: the user has just said
      // "tell me about this channel's content" in product terms, so the system
      // dialog is asking the same question they already answered. PushAsk owns
      // the caps, so this is a no-op once permission is settled either way.
      if (mounted) {
        unawaited(PushAsk.maybeAsk(context, ref, trigger: PushAskTrigger.channelFollowed));
      }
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
    _dayHide?.cancel();
    _dwellAd?.cancel();
    _sub?.cancel();
    _uploadSub?.cancel();
    _input.dispose();
    _scroll.dispose();
    super.dispose();
  }

  /// The pinned post, if the loaded page holds one. Latest wins when several
  /// are pinned, matching how the bar reads: the most recent pin is the notice.
  ChannelPost? get _pinned {
    ChannelPost? found;
    for (final p in _posts) {
      if (p.pinned) found = p;
    }
    return found;
  }

  /// Brings [id] into view. Approximate, like the chat's equivalent: exact
  /// offsets need item extents, and posts do not have fixed ones.
  void _scrollToPost(String id) {
    final i = _posts.indexWhere((p) => p.id == id);
    if (i < 0 || !_scroll.hasClients) return;
    final frac = _posts.isEmpty ? 0.0 : i / _posts.length;
    _scroll.animateTo(_scroll.position.maxScrollExtent * frac,
        duration: const Duration(milliseconds: 250), curve: Curves.easeOut);
  }

  /// Names the day at the top of the viewport while the reader scrolls, then
  /// hides it — it answers "where am I", which is only a question while moving.
  void _trackDay() {
    if (!mounted || _posts.isEmpty) return;
    final id = _days.topmostVisible([for (final p in _posts) p.id], TgFloat.headerInset(context));
    if (id == null) return;
    final at = _posts.where((p) => p.id == id);
    final day = at.isEmpty ? null : tgParseDay(at.first.createdAt);
    if (day == null) return;
    final label = tgDayLabel(day);
    // Stand down while this day's own separator is on screen — the floating
    // label exists to answer the question the separator has already answered.
    final show = !_days.isOnScreen('chip:$label', TgFloat.headerInset(context));
    if (label != _floatDay || show != _dayVisible) {
      setState(() {
        _floatDay = label;
        _dayVisible = show;
      });
    }
    if (!show) {
      _dayHide?.cancel();
      return;
    }
    _dayHide?.cancel();
    _dayHide = Timer(const Duration(milliseconds: 1100), () {
      if (mounted) setState(() => _dayVisible = false);
    });
  }

  /// Opens the shared emoji + sticker sheet for a channel post.
  ///
  /// Emoji is typed into the draft; a sticker is posted straight away. That is
  /// what the chat side does, and it is what makes the two composers behave the
  /// same rather than merely look the same.
  Future<void> _pickEmojiOrSticker() async {
    FocusScope.of(context).unfocus();
    final picked = await showEmojiStickerSheet(context);
    if (picked == null || !mounted) return;
    if (picked.emoji != null) {
      final sel = _input.selection;
      final text = _input.text;
      final start = sel.start < 0 ? text.length : sel.start;
      final end = sel.end < 0 ? text.length : sel.end;
      _input.value = TextEditingValue(
        text: text.replaceRange(start, end, picked.emoji!),
        selection: TextSelection.collapsed(offset: start + picked.emoji!.length),
      );
      setState(() {});
      return;
    }
    if (picked.gifUrl != null) {
      await _postGif(picked.gifUrl!);
      return;
    }
    if (picked.fileId != null) {
      await _postSticker(picked.fileId!);
    }
  }

  /// Posts a sticker to the channel.
  ///
  /// This branch was missing, so tapping a sticker in a channel closed the
  /// sheet and did nothing at all — the worst kind of broken, because it looks
  /// like the tap was never registered.
  Future<void> _postSticker(String fileId) async {
    if (_posting) return;
    setState(() => _posting = true);
    final messenger = ScaffoldMessenger.of(context);
    try {
      final p = await ref.read(apiClientProvider).createChannelPost(widget.channelId, fileId: fileId, kind: 'sticker');
      _append([p]);
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(apiErrorMessage(e, fallback: 'Could not post that sticker'))));
    }
    if (mounted) setState(() => _posting = false);
  }

  /// Fetches a GIPHY GIF and posts it as an ordinary attachment, the same way
  /// the chat composer does.
  Future<void> _postGif(String url) async {
    if (_posting) return;
    setState(() => _posting = true);
    final messenger = ScaffoldMessenger.of(context);
    File? tmp;
    try {
      final res = await Dio().get<List<int>>(url,
          options: Options(responseType: ResponseType.bytes, receiveTimeout: const Duration(seconds: 45)));
      final bytes = res.data;
      if (bytes == null || bytes.isEmpty) throw Exception('empty');
      tmp = File('${Directory.systemTemp.path}/giphy_${DateTime.now().microsecondsSinceEpoch}.gif');
      await tmp.writeAsBytes(bytes, flush: true);
      final api = ref.read(apiClientProvider);
      final file = await api.uploadFile(file: tmp, name: 'giphy.gif');
      final p = await api.createChannelPost(widget.channelId, fileId: file.id);
      _append([p]);
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(apiErrorMessage(e, fallback: 'Could not post that GIF'))));
    } finally {
      if (tmp != null && await tmp.exists()) {
        await tmp.delete();
      }
      if (mounted) setState(() => _posting = false);
    }
  }
  @override
  Widget build(BuildContext context) {
    final myId = ref.watch(sessionProvider).user?.id ?? '';
    final ch = _channel;
    // Owner OR a promoted admin, by the role the server reports — not by an
    // id comparison alone.
    //
    // The channel INFO screen has always worked this way; the post list did
    // not, so the same person saw admin controls on one screen and a
    // subscriber's menu on the other. It cost the owner too: a response that
    // does not carry owner_id made the comparison false and took Pin, Edit and
    // Delete off every post.
    final isAdmin = ch != null &&
        (ch.myRole == 'owner' || ch.myRole == 'admin' || (ch.ownerId.isNotEmpty && ch.ownerId == myId));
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
      // The wallpaper runs the full height of the screen and the header floats
      // on top of it, rather than the header cutting it off at a hard line.
      extendBodyBehindAppBar: true,
      body: PopScope(
        canPop: !_selectingPosts,
        onPopInvokedWithResult: (didPop, _) {
          if (!didPop && _selectingPosts) setState(_selectedPosts.clear);
        },
        child: TgWallpaper(
        child: Padding(
          padding: EdgeInsets.only(top: TgFloat.headerInset(context)),
          child: Column(
          children: [
            // Pinned post, as a bar under the header — the way the reference
            // shows it. The channel could pin a post and mark it "Pinned" in
            // place, but nothing surfaced it at the top, so a pin only helped
            // someone already scrolled to the post it was on.
            if (_pinned != null)
              _ChannelPinnedBar(post: _pinned!, onTap: () => _scrollToPost(_pinned!.id)),
            Expanded(
              child: Stack(
                children: [
              _loading
                  ? Center(child: CircularProgressIndicator(color: Tg.accent))
                  : (_posts.isEmpty && uploads.isEmpty)
                      ? _EmptyState(isAdmin: isAdmin)
                      : NotificationListener<ScrollNotification>(
                          onNotification: (n) {
                            if (n is ScrollUpdateNotification) _trackDay();
                            return false;
                          },
                          child: ListView.builder(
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
                            final prev = i > 0 ? _posts[i - 1] : null;
                            final day = tgParseDay(_posts[i].createdAt);
                            final prevDay = tgParseDay(prev?.createdAt);
                            final newDay = day != null && (prevDay == null || !tgSameDay(prevDay, day));
                            return Column(
                              key: _days.keyFor(_posts[i].id),
                              crossAxisAlignment: CrossAxisAlignment.stretch,
                              children: [
                                if (newDay)
                                  Padding(
                                    key: _days.keyFor('chip:${tgDayLabel(day)}'),
                                    padding: const EdgeInsets.symmetric(vertical: 8),
                                    child: TgDateChip(label: tgDayLabel(day)),
                                  ),
                                _promo(i, _PostCard(
                            post: _posts[i],
                            channelId: widget.channelId,
                            headers: _authHeaders,
                            api: ref.read(apiClientProvider),
                            isAdmin: isAdmin,
                            onOpenVideo: _openChannelVideo,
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
                            )),
                              ],
                            );
                          },
                        ),
                        ),
                  // Names the day at the top while the reader moves, then gets
                  // out of the way. Ignores pointers so it never eats a tap
                  // meant for the post underneath it.
                  Positioned(
                    top: 6,
                    left: 0,
                    right: 0,
                    child: IgnorePointer(
                      child: AnimatedOpacity(
                        opacity: _dayVisible && _floatDay.isNotEmpty ? 1 : 0,
                        duration: const Duration(milliseconds: 180),
                        child: TgDateChip(label: _floatDay, floating: true),
                      ),
                    ),
                  ),
                ],
              ),
            ),
            if (isAdmin)
              _Composer(
                controller: _input,
                posting: _posting,
                attaching: _attaching,
                onPost: _post,
                onAttach: _attachMenu,
                onCamera: _quickCamera,
                onEmoji: _pickEmojiOrSticker,
              )
            else if (canSubscribe)
              _JoinBar(busy: _busySub, onJoin: _subscribe),
          ],
        ),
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
  Size get preferredSize => const Size.fromHeight(TgFloat.headerHeight);

  @override
  Widget build(BuildContext context) {
    final ch = channel;
    final subs = ch == null ? '' : '${ch.subscribers} subscriber${ch.subscribers == 1 ? '' : 's'}';
    return TgFloatingHeader(
      avatar: ch == null ? const SizedBox(width: 38, height: 38) : _ChannelAvatar(channel: ch, version: version, size: 38),
      title: ch?.title ?? 'Channel',
      subtitle: subs,
      onTitleTap: ch == null ? null : onTitle,
      onBack: onBack,
      actions: [
        TgHeaderAction(icon: Icons.search_rounded, tooltip: 'Search', onTap: onSearch),
        if (isAdmin || canMute)
          SizedBox(
            width: 42,
            height: TgFloat.bar,
            child: PopupMenuButton<String>(
                padding: EdgeInsets.zero,
                icon: Icon(Icons.more_vert_rounded, color: Tg.title, size: 22),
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
          ),
      ],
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

  /// Opens a channel video through the ad pre-roll + Up-Next queue (screen
  /// state owns it, for a stable context). Null → videos open directly.
  final void Function(String postId, Attachment att, String url)? onOpenVideo;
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
    this.onOpenVideo,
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
    // A sticker, or a message that is only emoji, IS the message — it does not
    // get a container. A 132px sticker inside a full-width card with a divider
    // and a comment bar reads as an announcement about a sticker rather than
    // the sticker itself, and the chat side has never drawn one that way.
    final emojiOnly = att == null && !post.isAlbum && isEmojiOnlyMessage(post.body);
    final bare = (post.kind == 'sticker' && att != null) || emojiOnly;
    final card = GestureDetector(
      onLongPressStart: (selecting || !hasMenu) ? null : (d) => _menu(context, d.globalPosition),
      child: Container(
        margin: const EdgeInsets.fromLTRB(8, 4, 44, 4),
        decoration: bare
            ? null
            : BoxDecoration(
                color: Tg.incoming,
                borderRadius: BorderRadius.circular(14),
                boxShadow: const [BoxShadow(color: Color(0x14000000), blurRadius: 1.5, offset: Offset(0, 1))],
              ),
        clipBehavior: bare ? Clip.none : Clip.antiAlias,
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
                // Edge to edge inside the card, not inset by 6px. The inset drew
                // a visible frame around every photo; the card's own rounded
                // clip already finishes the corners, and this is how a channel
                // photo reads in Telegram — media to the edges, footer beneath.
                Padding(
                  padding: EdgeInsets.zero,
                  child: GestureDetector(
                    onLongPressStart: (d) => _menu(context, d.globalPosition), // long-press album → options
                    child: AlbumGrid(
                      attachments: post.attachments,
                      urlFor: (fid) => api.channelFileUrl(channelId, fid),
                      posterFor: (fid) => api.channelPosterUrl(channelId, fid),
                      api: api,
                      headers: headers,
                      // Card margins only (8 left, 44 right) — the inner inset is gone.
                      maxWidth: MediaQuery.of(context).size.width - 8 - 44,
                      fileChipBuilder: _chip,
                      asFile: post.meta?['as_file'] == true,
                      mine: isAdmin,
                    ),
                  ),
                )
              // A sticker is a picture, not a document. Without this branch the
              // post fell through to the file card and a Lottie sticker
              // broadcast to a channel as "1f388.json · 13.8 KB".
              else if (post.kind == 'sticker' && att != null)
                Padding(
                  padding: const EdgeInsets.fromLTRB(2, 2, 10, 0),
                  child: SizedBox(
                    width: 132,
                    height: 132,
                    child: StickerImage(
                      sticker: StickerItem(id: att.id, fileId: att.id, name: att.name),
                      url: api.channelFileUrl(channelId, att.id),
                      headers: headers,
                      width: 132,
                      height: 132,
                      loop: false,
                    ),
                  ),
                )
              else if (att != null)
                _attachment(context, att),
              if (post.body.isNotEmpty)
                emojiOnly
                    ? Padding(
                        padding: const EdgeInsets.fromLTRB(2, 2, 12, 0),
                        child: Text(post.body.trim(), style: const TextStyle(fontSize: 46, height: 1.15)),
                      )
                    : Padding(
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
                  if (bare)
                    GestureDetector(
                      onTap: () => Navigator.of(context).push(MaterialPageRoute(
                        builder: (_) => PostCommentsScreen(channelId: channelId, postId: post.id, isAdmin: isAdmin),
                      )),
                      behavior: HitTestBehavior.opaque,
                      child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 6),
                        child: Row(mainAxisSize: MainAxisSize.min, children: [
                          Icon(Icons.mode_comment_outlined, size: 16, color: Tg.accent),
                          if (post.comments > 0) ...[
                            const SizedBox(width: 4),
                            Text('${post.comments}', style: tgText(12.5, color: Tg.accent, letterSpacing: 0)),
                          ],
                        ]),
                      ),
                    ),
                  _iconBtn(Icons.add_reaction_outlined, onAddReaction),
                  if (!(restrictSharing && !isAdmin)) _iconBtn(Icons.reply_rounded, onShare),
                ],
              ),
            ),
            // "Leave a comment" full-width row (Telegram-style). Bare posts get
            // the compact form above instead — a full-width divider hanging in
            // the wallpaper under a sticker reads as a broken card.
            if (!bare)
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

  /// Opens a post attachment; channel VIDEOS get an automatic interstitial
  /// pre-roll first (no dialog — tap, ad, then the video). Without this,
  /// tapping the thumbnail/play badge streamed the video with zero ads while
  /// only the web share link carried the ad wall — so everyone in the channel
  /// learned to tap the thumbnail and the whole content surface earned
  /// nothing. The player opens strictly AFTER the ad is dismissed (see
  /// showVideoPreroll), premium and ad-free builds skip it, and a genuine
  /// no-fill still plays the video. Admins are exempt: it's their own content.
  void _openGated(BuildContext context, Attachment att, String url) {
    // Non-admin videos go through the screen-owned opener (ad pre-roll + the
    // Up-Next keep-watching queue). Admins and images open directly.
    if (att.kind == FileKind.video && !isAdmin && onOpenVideo != null) {
      onOpenVideo!(post.id, att, url);
      return;
    }
    unawaited(openAttachment(context, url: url, headers: headers, att: att, api: api));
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
          onTap: () => _openGated(context, att, url),
          onDownload: isAdmin ? null : () => saveAttachmentToDevice(context, fileId: att.id, url: api.channelFileUrl(channelId, att.id, download: true), name: att.name, sizeBytes: att.sizeBytes, kind: att.kind),
        );
      }
      child = _videoCard(att);
    } else {
      child = _chip(att);
    }
    return GestureDetector(
      onTap: () => _openGated(context, att, url),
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
              // Presigned by the server in the post payload — paints without a
              // resolve round trip (the black-thumbnail fix).
              directUrl: att.posterUrl,
              api: api,
              height: 200,
              width: double.infinity,
              fallback: videoPosterFallback(height: 200, iconSize: 44),
            ),
            videoPlayBadge(),
            Positioned(left: 8, top: 8, child: videoDurationBadge(att.durationLabel)),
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
    // Floats like the composer it stands in for, so a channel you have not
    // joined does not get a different bottom edge to one you have.
    return Padding(
      padding: EdgeInsets.fromLTRB(TgFloat.side, 4, TgFloat.side, MediaQuery.of(context).viewPadding.bottom + 8),
      child: DecoratedBox(
        decoration: TgFloat.decoration(),
        child: SizedBox(
        height: TgFloat.bar,
        child: InkWell(
          borderRadius: BorderRadius.circular(TgFloat.radius),
          onTap: busy ? null : onJoin,
          child: Center(
            child: busy
                ? SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2, color: Tg.accent))
                : Text('JOIN CHANNEL', style: tgText(15, color: Tg.accent, weight: FontWeight.w600, letterSpacing: 0.3)),
          ),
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
  final VoidCallback onEmoji;
  const _Composer({
    required this.controller,
    required this.posting,
    required this.attaching,
    required this.onPost,
    required this.onAttach,
    required this.onCamera,
    required this.onEmoji,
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
    return TgComposerShell(
      field: TextField(
        controller: widget.controller,
        minLines: 1,
        maxLines: 4,
        style: tgText(16, color: Tg.bubbleText, letterSpacing: 0),
        cursorColor: Tg.accent,
        decoration: InputDecoration(
          isDense: true,
          hintText: 'Broadcast a post',
          hintStyle: tgText(16, color: Tg.placeholder, letterSpacing: 0),
          contentPadding: const EdgeInsets.fromLTRB(16, 14, 4, 15),
          border: InputBorder.none,
        ),
      ),
      // Attach sits at the pill's right edge, as in the reference.
      trailing: [
        // The chat composer has had an emoji button since the sheet was merged;
        // the channel one never got it, so posting a channel update meant
        // reaching for the system keyboard's emoji key while the chat next door
        // had a picker.
        GestureDetector(
          onTap: widget.onEmoji,
          behavior: HitTestBehavior.opaque,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(4, 12, 3, 13),
            child: Icon(Icons.emoji_emotions_outlined, color: Tg.icon, size: 24),
          ),
        ),
        GestureDetector(
          onTap: widget.attaching ? null : widget.onAttach,
          behavior: HitTestBehavior.opaque,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(4, 12, 14, 13),
            child: widget.attaching
                ? SizedBox(width: 24, height: 24, child: CircularProgressIndicator(strokeWidth: 2, color: Tg.accent))
                : Icon(Icons.attach_file_rounded, color: Tg.icon, size: 24),
          ),
        ),
      ],
      // Empty field → quick camera; typing → send. The circle stays filled
      // either way, so the primary action never fades into the chrome.
      action: hasText || widget.posting
          ? TgComposerAction(icon: Icons.send_rounded, onTap: widget.onPost, busy: widget.posting, tooltip: 'Post')
          : TgComposerAction(icon: Icons.photo_camera_rounded, onTap: widget.onCamera, tooltip: 'Camera'),
    );
  }
}

/// The pinned-post bar under a channel's header.
class _ChannelPinnedBar extends StatelessWidget {
  final ChannelPost post;
  final VoidCallback onTap;
  const _ChannelPinnedBar({required this.post, required this.onTap});

  @override
  Widget build(BuildContext context) {
    final text = post.body.trim().isEmpty
        ? (post.firstAttachment?.name ?? 'Attachment')
        : post.body.trim();
    return GestureDetector(
      onTap: onTap,
      child: Container(
        margin: const EdgeInsets.fromLTRB(8, 0, 8, 4),
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
        decoration: BoxDecoration(
          color: Tg.cellBg,
          borderRadius: BorderRadius.circular(14),
          boxShadow: const [BoxShadow(color: Color(0x14000000), blurRadius: 3, offset: Offset(0, 1))],
        ),
        child: Row(children: [
          // An accent rule down the left, as in the reference — it reads as a
          // quotation of the post rather than a message in its own right.
          Container(width: 3, height: 30, decoration: BoxDecoration(color: Tg.accent, borderRadius: BorderRadius.circular(2))),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('Pinned Message', style: tgText(12.5, color: Tg.accent, weight: FontWeight.w600, letterSpacing: 0)),
                Text(text, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(14, color: Tg.title, letterSpacing: 0)),
              ],
            ),
          ),
          Icon(Icons.push_pin_rounded, size: 18, color: Tg.icon),
        ]),
      ),
    );
  }
}
