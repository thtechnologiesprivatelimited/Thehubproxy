import 'dart:async';
import 'dart:math' as math;

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:video_player/video_player.dart';

import '../../ads/rewarded_gate.dart';
import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/buttons.dart';
import '../../widgets/file_tiles.dart';
import '../../widgets/glass.dart';
import '../player/video_player_screen.dart';

/// The in-app landing for a shared link (the web funnel's "Open in ByteBox"
/// deep link arrives here). Previews the shared file and saves it to the
/// viewer's account — the save-to-ByteBox growth loop.
class ShareScreen extends ConsumerStatefulWidget {
  final String token;
  const ShareScreen({super.key, required this.token});

  @override
  ConsumerState<ShareScreen> createState() => _ShareScreenState();
}

class _ShareScreenState extends ConsumerState<ShareScreen> {
  late final Future<ShareView> _future = ref.read(apiClientProvider).getShare(widget.token);
  bool _saving = false;
  bool _saved = false;

  Future<void> _save() async {
    final messenger = ScaffoldMessenger.of(context);
    setState(() => _saving = true);
    try {
      await ref.read(apiClientProvider).saveShare(widget.token);
      if (!mounted) return;
      setState(() {
        _saving = false;
        _saved = true;
      });
      messenger.showSnackBar(const SnackBar(content: Text('Saved to your ByteBox')));
    } catch (_) {
      if (!mounted) return;
      setState(() => _saving = false);
      messenger.showSnackBar(const SnackBar(content: Text('Sign in to save this file')));
    }
  }

  /// The watch flow: the channel only ever shows the short preview — the full
  /// video lives here, behind a rewarded ad ("watch an ad to watch the video").
  /// Premium users and ad-free builds skip straight to the player.
  void _watchFullVideo(ShareView share) {
    // Opt-in first: the ad is offered, never sprung on a tap that looks like it
    // opens the video. See [showRewardedOptIn].
    unawaited(showRewardedOptIn(
      context,
      title: 'Watch an ad to continue',
      message: 'Play a short video ad and the full video unlocks right after.',
      cta: 'Watch ad',
      placement: 'share_gate',
      proceed: () {
        if (!mounted) return;
        Navigator.of(context).push(MaterialPageRoute(
          builder: (_) => VideoPlayerScreen.url(url: share.streamUrl, name: share.file.name),
        ));
      },
    ));
  }

  bool _playable(ShareView share) =>
      (share.file.kind == FileKind.video || share.file.kind == FileKind.audio) && share.streamUrl.isNotEmpty;

  /// Playable media gets the free preview: a muted clip that plays inline and
  /// then walls off with "Watch full video". Everything else keeps the static
  /// poster/icon tile.
  Widget _preview(ShareView share) {
    if (_playable(share)) {
      return _SharePreview(share: share, onWatchFull: () => _watchFullVideo(share));
    }
    return _posterTile(share, icon: iconForKind(share.file.kind));
  }

  @override
  Widget build(BuildContext context) {
    return AuroraScaffold(
      appBar: AppBar(leading: const BackButton()),
      body: FutureBuilder<ShareView>(
        future: _future,
        builder: (context, snap) {
          if (snap.connectionState == ConnectionState.waiting) {
            return Center(child: CircularProgressIndicator(color: AppColors.accentCyan));
          }
          if (snap.hasError || !snap.hasData) {
            return Center(
              child: Padding(
                padding: const EdgeInsets.all(32),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(Icons.link_off_rounded, size: 40, color: AppColors.textTertiary),
                    const SizedBox(height: 14),
                    Text('Link unavailable', style: AppText.title()),
                    const SizedBox(height: 4),
                    Text('This link is invalid or was removed.', textAlign: TextAlign.center, style: AppText.body(color: AppColors.textSecondary)),
                  ],
                ),
              ),
            );
          }
          final share = snap.data!;
          return Center(
            child: SingleChildScrollView(
              padding: const EdgeInsets.all(20),
              child: GlassCard(
                glowColor: AppColors.accentViolet,
                padding: const EdgeInsets.all(18),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    _preview(share),
                    const SizedBox(height: 16),
                    Text(share.file.name, textAlign: TextAlign.center, style: AppText.title()),
                    const SizedBox(height: 4),
                    Text.rich(
                      TextSpan(children: [
                        TextSpan(text: formatBytes(share.file.sizeBytes), style: AppText.caption().copyWith(fontFeatures: AppText.number(12).fontFeatures)),
                        TextSpan(text: ' · shared by ${share.ownerName}', style: AppText.caption()),
                        if (share.ownerUsername?.isNotEmpty ?? false)
                          TextSpan(text: ' (@${share.ownerUsername})', style: AppText.caption(color: AppColors.textTertiary)),
                      ]),
                    ),
                    const SizedBox(height: 18),
                    if (_playable(share)) ...[
                      GradientButton(
                        label: 'Watch full video',
                        icon: Icons.play_arrow_rounded,
                        onPressed: () => _watchFullVideo(share),
                      ),
                      const SizedBox(height: 10),
                    ],
                    GradientButton(
                      label: _saved ? 'Saved to your ByteBox' : 'Save to my ByteBox',
                      icon: _saved ? Icons.check_rounded : Icons.cloud_done_rounded,
                      loading: _saving,
                      onPressed: _saved ? null : _save,
                    ),
                  ],
                ),
              ),
            ),
          );
        },
      ),
    );
  }
}

/// Fixed-height tile used behind the preview: the share poster (an animated
/// looping clip for ingested videos, a still frame otherwise) with an optional
/// centred glyph.
Widget _posterTile(ShareView share, {IconData? icon, Widget? child}) => Container(
      height: 200,
      width: double.infinity,
      decoration: BoxDecoration(color: AppColors.videoBlack, borderRadius: BorderRadius.circular(AppRadii.listRow)),
      clipBehavior: Clip.antiAlias,
      child: Stack(
        fit: StackFit.expand,
        alignment: Alignment.center,
        children: [
          if (share.posterUrl.isNotEmpty)
            CachedNetworkImage(imageUrl: share.posterUrl, fit: BoxFit.cover, errorWidget: (_, _, _) => const SizedBox.shrink()),
          if (icon != null)
            Center(
              child: Container(
                width: 60,
                height: 60,
                decoration: BoxDecoration(shape: BoxShape.circle, color: Colors.black.withValues(alpha: 0.45)),
                child: Icon(icon, color: Colors.white, size: 34),
              ),
            ),
          ?child,
        ],
      ),
    );

/// The free taste of a shared video: plays muted inline, stops at the server's
/// `preview_seconds`, then walls the rest behind "Watch full video" (which the
/// parent routes through the rewarded-ad gate). Falls back to the plain poster
/// tile if the stream can't be opened, so the watch path is never lost.
class _SharePreview extends StatefulWidget {
  const _SharePreview({required this.share, required this.onWatchFull});

  final ShareView share;
  final VoidCallback onWatchFull;

  @override
  State<_SharePreview> createState() => _SharePreviewState();
}

class _SharePreviewState extends State<_SharePreview> {
  VideoPlayerController? _c;
  bool _gated = false;
  bool _failed = false;
  // True when the wall cut the clip short; false when the whole thing simply
  // played out (a clip shorter than the preview window), which changes the copy.
  bool _cutShort = false;

  // Floor of 10s: an older server still reports its previous 5s default.
  int get _capSeconds => math.max(widget.share.previewSeconds, 10);

  @override
  void initState() {
    super.initState();
    _init();
  }

  Future<void> _init() async {
    // The share stream is public (no bearer) — it 302s to a presigned R2 URL,
    // which both platform players follow.
    final c = VideoPlayerController.networkUrl(Uri.parse(widget.share.streamUrl));
    try {
      await c.initialize();
      if (!mounted) {
        await c.dispose();
        return;
      }
      await c.setVolume(0); // muted while previewing; sound belongs to full playback
      await c.play();
      c.addListener(_tick);
      setState(() => _c = c);
    } catch (_) {
      await c.dispose();
      if (mounted) setState(() => _failed = true);
    }
  }

  // Deliberately does NOT setState per position update (that rebuild storm was a
  // real bug in the file player); the progress bar listens to the controller
  // directly and only the one-shot wall flips state here.
  void _tick() {
    final c = _c;
    if (c == null || _gated) return;
    final v = c.value;
    final cap = Duration(seconds: _capSeconds);
    final ended = v.duration > Duration.zero && v.position >= v.duration;
    if (v.position < cap && !ended) return;
    c.pause();
    if (mounted) {
      setState(() {
        _gated = true;
        _cutShort = !ended;
      });
    }
  }

  Future<void> _replay() async {
    final c = _c;
    if (c == null) return;
    await c.seekTo(Duration.zero);
    await c.play();
    if (mounted) setState(() => _gated = false);
  }

  @override
  void dispose() {
    _c?.removeListener(_tick);
    _c?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = _c;
    if (_failed || c == null) {
      // Still loading, or the stream refused to open: the poster tile keeps the
      // whole surface tappable straight to full playback.
      return GestureDetector(
        onTap: widget.onWatchFull,
        child: _posterTile(widget.share, icon: _failed ? Icons.play_arrow_rounded : null, child: _failed ? null : Center(child: CircularProgressIndicator(color: AppColors.accentCyan))),
      );
    }

    return Container(
      height: 200,
      width: double.infinity,
      decoration: BoxDecoration(color: AppColors.videoBlack, borderRadius: BorderRadius.circular(AppRadii.listRow)),
      clipBehavior: Clip.antiAlias,
      child: Stack(
        fit: StackFit.expand,
        alignment: Alignment.center,
        children: [
          FittedBox(
            fit: BoxFit.cover,
            child: SizedBox(
              width: c.value.size.width,
              height: c.value.size.height,
              child: VideoPlayer(c),
            ),
          ),
          if (!_gated) ...[
            Positioned(
              top: 10,
              left: 10,
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 3),
                decoration: BoxDecoration(color: Colors.black.withValues(alpha: 0.55), borderRadius: BorderRadius.circular(6)),
                child: Text('Preview · ${_capSeconds}s', style: AppText.caption(color: Colors.white)),
              ),
            ),
            Positioned(
              left: 0,
              right: 0,
              bottom: 0,
              child: ValueListenableBuilder<VideoPlayerValue>(
                valueListenable: c,
                builder: (_, v, _) {
                  final pct = (v.position.inMilliseconds / (_capSeconds * 1000)).clamp(0.0, 1.0);
                  return LinearProgressIndicator(
                    value: pct,
                    minHeight: 3,
                    backgroundColor: Colors.white.withValues(alpha: 0.2),
                    valueColor: AlwaysStoppedAnimation(AppColors.accentCyan),
                  );
                },
              ),
            ),
          ],
          if (_gated)
            Container(
              color: Colors.black.withValues(alpha: 0.72),
              padding: const EdgeInsets.all(16),
              child: Column(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Text(
                    _cutShort ? "That's the ${_capSeconds}s preview" : 'Preview finished',
                    textAlign: TextAlign.center,
                    style: AppText.body(color: Colors.white),
                  ),
                  const SizedBox(height: 12),
                  FilledButton.icon(
                    onPressed: widget.onWatchFull,
                    icon: const Icon(Icons.play_arrow_rounded, size: 20),
                    label: const Text('Watch full video'),
                  ),
                  const SizedBox(height: 6),
                  TextButton.icon(
                    onPressed: _replay,
                    icon: const Icon(Icons.replay_rounded, size: 16, color: Colors.white70),
                    label: Text('Replay preview', style: AppText.caption(color: Colors.white70)),
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}
