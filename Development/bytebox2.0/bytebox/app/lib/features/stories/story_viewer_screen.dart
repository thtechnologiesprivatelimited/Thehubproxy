import 'dart:async';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:video_player/video_player.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../chat/tg_theme.dart';

const _imageDuration = Duration(seconds: 5);

/// Full-screen story viewer (Instagram/Telegram-style): progress bars at the top,
/// auto-advance (images ~5s, videos by length), tap left/right to move, hold to
/// pause. Steps across authors (groups) and their items; marks each seen.
class StoryViewerScreen extends ConsumerStatefulWidget {
  final List<StoryGroup> groups;
  final int initialGroup;
  const StoryViewerScreen({super.key, required this.groups, required this.initialGroup});

  @override
  ConsumerState<StoryViewerScreen> createState() => _StoryViewerScreenState();
}

class _StoryViewerScreenState extends ConsumerState<StoryViewerScreen> with SingleTickerProviderStateMixin {
  late int _gi = widget.initialGroup;
  int _ii = 0;
  late final AnimationController _imgCtrl; // drives image progress (0–1)
  VideoPlayerController? _video;
  Map<String, String> _headers = const {};
  bool _headersReady = false; // media needs auth headers — don't load until set

  StoryGroup get _group => widget.groups[_gi];
  StoryItem get _item => _group.items[_ii];

  @override
  void initState() {
    super.initState();
    _imgCtrl = AnimationController(vsync: this, duration: _imageDuration)
      ..addListener(() => setState(() {}))
      ..addStatusListener((s) {
        if (s == AnimationStatus.completed) _next();
      });
    ref.read(apiClientProvider).authHeaders().then((h) {
      if (mounted) {
        setState(() {
          _headers = h;
          _headersReady = true;
        });
        _showItem();
      }
    });
  }

  Future<void> _showItem() async {
    _imgCtrl.stop();
    _imgCtrl.reset();
    await _video?.dispose();
    _video = null;
    final api = ref.read(apiClientProvider);
    api.viewStory(_item.id).catchError((_) {}); // mark seen (best-effort)
    if (_item.isVideo) {
      final c = VideoPlayerController.networkUrl(Uri.parse(api.storyMediaUrl(_item.id)), httpHeaders: _headers);
      try {
        await c.initialize();
        if (!mounted) {
          await c.dispose();
          return;
        }
        c.addListener(_onVideoTick);
        await c.play();
        setState(() => _video = c);
      } catch (_) {
        _next(); // unplayable → skip
      }
    } else {
      setState(() {});
      _imgCtrl.forward(from: 0);
    }
  }

  void _onVideoTick() {
    final c = _video;
    if (c == null || !c.value.isInitialized) return;
    final d = c.value.duration.inMilliseconds;
    if (d > 0 && c.value.position >= c.value.duration) _next();
    setState(() {});
  }

  double get _progress {
    if (_item.isVideo) {
      final c = _video;
      if (c == null || !c.value.isInitialized || c.value.duration.inMilliseconds == 0) return 0;
      return (c.value.position.inMilliseconds / c.value.duration.inMilliseconds).clamp(0.0, 1.0);
    }
    return _imgCtrl.value;
  }

  void _next() {
    if (_ii < _group.items.length - 1) {
      setState(() => _ii++);
      _showItem();
    } else if (_gi < widget.groups.length - 1) {
      setState(() {
        _gi++;
        _ii = 0;
      });
      _showItem();
    } else {
      Navigator.of(context).maybePop();
    }
  }

  void _prev() {
    if (_ii > 0) {
      setState(() => _ii--);
      _showItem();
    } else if (_gi > 0) {
      setState(() {
        _gi--;
        _ii = widget.groups[_gi].items.length - 1;
      });
      _showItem();
    }
  }

  void _setPaused(bool p) {
    if (_item.isVideo) {
      p ? _video?.pause() : _video?.play();
    } else {
      p ? _imgCtrl.stop() : _imgCtrl.forward();
    }
  }

  @override
  void dispose() {
    _imgCtrl.dispose();
    _video?.removeListener(_onVideoTick);
    _video?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final w = MediaQuery.of(context).size.width;
    final api = ref.read(apiClientProvider);
    return Scaffold(
      backgroundColor: Colors.black,
      body: GestureDetector(
        onTapUp: (d) => d.localPosition.dx < w * 0.32 ? _prev() : _next(),
        onLongPressStart: (_) => _setPaused(true),
        onLongPressEnd: (_) => _setPaused(false),
        onVerticalDragEnd: (d) {
          if ((d.primaryVelocity ?? 0) > 200) Navigator.of(context).maybePop();
        },
        child: Stack(
          fit: StackFit.expand,
          children: [
            // Media. Wait for auth headers before loading — otherwise the first
            // (header-less) request 401s and CachedNetworkImage caches the failure.
            Center(
              child: !_headersReady
                  ? const CircularProgressIndicator(color: Colors.white)
                  : _item.isVideo
                      ? (_video != null && _video!.value.isInitialized
                          ? AspectRatio(aspectRatio: _video!.value.aspectRatio, child: VideoPlayer(_video!))
                          : const CircularProgressIndicator(color: Colors.white))
                      : CachedNetworkImage(
                          imageUrl: api.storyMediaUrl(_item.id),
                          httpHeaders: _headers,
                          fit: BoxFit.contain,
                          placeholder: (_, _) => const CircularProgressIndicator(color: Colors.white),
                          errorWidget: (_, _, _) => const Icon(Icons.broken_image_outlined, color: Colors.white54, size: 48),
                        ),
            ),
            // Top gradient + progress bars + header.
            Positioned(
              top: 0,
              left: 0,
              right: 0,
              child: Container(
                padding: EdgeInsets.only(top: MediaQuery.of(context).padding.top + 8, left: 10, right: 10, bottom: 10),
                decoration: const BoxDecoration(gradient: LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Colors.black54, Colors.transparent])),
                child: Column(
                  children: [
                    Row(
                      children: [
                        for (var i = 0; i < _group.items.length; i++)
                          Expanded(
                            child: Padding(
                              padding: const EdgeInsets.symmetric(horizontal: 2),
                              child: ClipRRect(
                                borderRadius: BorderRadius.circular(2),
                                child: LinearProgressIndicator(
                                  value: i < _ii ? 1.0 : (i == _ii ? _progress : 0.0),
                                  minHeight: 2.5,
                                  backgroundColor: Colors.white30,
                                  valueColor: const AlwaysStoppedAnimation(Colors.white),
                                ),
                              ),
                            ),
                          ),
                      ],
                    ),
                    const SizedBox(height: 10),
                    Row(children: [
                      TgAvatar(
                        label: _group.authorName.isNotEmpty ? _group.authorName : '?',
                        size: 34,
                        // A channel ring wears the channel's picture; authorId is
                        // the admin who posted and is not shown to subscribers.
                        imageUrl: !_group.hasAvatar
                            ? null
                            : (_group.isChannel && _group.channelId != null
                                ? api.channelAvatarUrl(_group.channelId!)
                                : api.userAvatarUrl(_group.authorId)),
                      ),
                      const SizedBox(width: 10),
                      Expanded(child: Text(_group.isSelf ? 'My Story' : _group.authorName, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(15, color: Colors.white, weight: FontWeight.w600))),
                      // Gated on the SERVER's per-story verdict, not on "is this
                      // my ring" — a channel story rings under the channel, so
                      // isSelf is false and the admin who posted it would
                      // otherwise have no way to take it down.
                      if (_item.canDelete)
                        IconButton(
                          icon: const Icon(Icons.delete_outline_rounded, color: Colors.white),
                          tooltip: 'Delete',
                          onPressed: _deleteCurrent,
                        ),
                      IconButton(icon: const Icon(Icons.close_rounded, color: Colors.white), onPressed: () => Navigator.of(context).maybePop()),
                    ]),
                  ],
                ),
              ),
            ),
            // Caption.
            if (_item.caption.isNotEmpty)
              Positioned(
                left: 16,
                right: 16,
                bottom: MediaQuery.of(context).padding.bottom + 24,
                child: Text(_item.caption, textAlign: TextAlign.center, style: tgText(15, color: Colors.white, weight: FontWeight.w500)),
              ),
          ],
        ),
      ),
    );
  }

  Future<void> _deleteCurrent() async {
    _setPaused(true);
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: Colors.white,
        title: Text('Delete story?', style: tgText(17, color: Tg.title, weight: FontWeight.w600)),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text('Cancel', style: tgText(15, color: Tg.subtitle))),
          TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text('Delete', style: tgText(15, color: Tg.destructive, weight: FontWeight.w700))),
        ],
      ),
    );
    if (ok != true) {
      _setPaused(false);
      return;
    }
    try {
      await ref.read(apiClientProvider).deleteStory(_item.id);
    } catch (_) {}
    if (mounted) Navigator.of(context).maybePop();
  }
}
