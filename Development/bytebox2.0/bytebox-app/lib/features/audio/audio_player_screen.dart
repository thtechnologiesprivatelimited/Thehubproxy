import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:video_player/video_player.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../player/playback_store.dart';
import '../share/share_link.dart';

String _fmt(Duration d) {
  final m = d.inMinutes.remainder(60).toString().padLeft(2, '0');
  final s = d.inSeconds.remainder(60).toString().padLeft(2, '0');
  final h = d.inHours;
  return h > 0 ? '$h:$m:$s' : '$m:$s';
}

/// A dedicated audio player. Uses the platform media player (via video_player,
/// which plays audio-only files) so there's no extra native dependency. Shows a
/// spinning disc, scrubber, play/pause, ±15s, and a speed toggle, and remembers
/// the resume position.
class AudioPlayerScreen extends ConsumerStatefulWidget {
  final FileItem file;
  const AudioPlayerScreen({super.key, required this.file});

  @override
  ConsumerState<AudioPlayerScreen> createState() => _AudioPlayerScreenState();
}

class _AudioPlayerScreenState extends ConsumerState<AudioPlayerScreen> with SingleTickerProviderStateMixin {
  VideoPlayerController? _c;
  bool _error = false;
  double _speed = 1.0;
  late FlutterSecureStorage _store;
  Timer? _saveTimer;
  late final AnimationController _disc =
      AnimationController(vsync: this, duration: const Duration(seconds: 14))..repeat();

  @override
  void initState() {
    super.initState();
    _store = ref.read(secureStorageProvider);
    _init();
  }

  Future<void> _init() async {
    final api = ref.read(apiClientProvider);
    final headers = await api.authHeaders();
    final c = VideoPlayerController.networkUrl(Uri.parse(api.fileContentUrl(widget.file.id)), httpHeaders: headers);
    try {
      await c.initialize();
      if (!mounted) {
        await c.dispose();
        return;
      }
      final resume = await readResumePosition(_store, widget.file.id);
      if (resume > Duration.zero && resume < c.value.duration) await c.seekTo(resume);
      await c.play();
      setState(() => _c = c);
      _saveTimer = Timer.periodic(const Duration(seconds: 5), (_) => _persist());
    } catch (_) {
      await c.dispose();
      if (mounted) setState(() => _error = true);
    }
  }

  void _persist() {
    final c = _c;
    if (c == null || !c.value.isInitialized) return;
    saveResumePosition(_store, widget.file.id, c.value.position, c.value.duration);
  }

  void _toggle() {
    final c = _c;
    if (c == null) return;
    c.value.isPlaying ? c.pause() : c.play();
  }

  void _nudge(int seconds) {
    final c = _c;
    if (c == null) return;
    final target = c.value.position + Duration(seconds: seconds);
    final clamped = target < Duration.zero
        ? Duration.zero
        : (target > c.value.duration ? c.value.duration : target);
    c.seekTo(clamped);
  }

  void _cycleSpeed() {
    final next = nextSpeed(_speed);
    _c?.setPlaybackSpeed(next);
    setState(() => _speed = next);
  }

  @override
  void dispose() {
    _saveTimer?.cancel();
    _persist();
    _disc.dispose();
    _c?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = _c;
    return Scaffold(
      backgroundColor: AppColors.canvas,
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        elevation: 0,
        title: Text('Now Playing', style: AppText.title()),
        actions: [
          IconButton(
            tooltip: 'Share link',
            icon: const Icon(Icons.ios_share_rounded, color: AppColors.primary),
            onPressed: () => createAndShareLink(
              ref: ref,
              file: widget.file,
              messenger: ScaffoldMessenger.of(context),
              context: context,
              origin: shareOriginFrom(context),
            ),
          ),
        ],
      ),
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(24, 8, 24, 28),
          child: Column(
            children: [
              const Spacer(),
              // Spinning disc artwork.
              RotationTransition(
                turns: _disc,
                child: Container(
                  width: 220,
                  height: 220,
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    gradient: AppGradients.aurora,
                    boxShadow: [auroraGlow(AppColors.primary, opacity: 0.18, blur: 30)],
                  ),
                  child: Center(
                    child: Container(
                      width: 64,
                      height: 64,
                      decoration: const BoxDecoration(shape: BoxShape.circle, color: AppColors.surface),
                      child: const Icon(Icons.music_note_rounded, color: AppColors.primary, size: 30),
                    ),
                  ),
                ),
              ),
              const SizedBox(height: 32),
              Text(widget.file.name, maxLines: 2, overflow: TextOverflow.ellipsis, textAlign: TextAlign.center, style: AppText.h2()),
              const SizedBox(height: 6),
              Text(formatBytes(widget.file.sizeBytes), style: AppText.caption()),
              const Spacer(),
              if (_error)
                Text('Could not play this audio', style: AppText.body(color: AppColors.textSecondary))
              else if (c == null)
                const CircularProgressIndicator(color: AppColors.primary)
              else
                ValueListenableBuilder<VideoPlayerValue>(
                  valueListenable: c,
                  builder: (_, v, _) {
                    final dur = v.duration;
                    final progress = dur.inMilliseconds == 0 ? 0.0 : (v.position.inMilliseconds / dur.inMilliseconds).clamp(0.0, 1.0);
                    return Column(
                      children: [
                        SliderTheme(
                          data: SliderThemeData(
                            trackHeight: 4,
                            activeTrackColor: AppColors.primary,
                            inactiveTrackColor: AppColors.surfacePressed,
                            thumbColor: AppColors.primary,
                            overlayColor: AppColors.primary.withValues(alpha: 0.15),
                            thumbShape: const RoundSliderThumbShape(enabledThumbRadius: 7),
                          ),
                          child: Slider(value: progress, onChanged: (val) => c.seekTo(dur * val)),
                        ),
                        Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 8),
                          child: Row(
                            mainAxisAlignment: MainAxisAlignment.spaceBetween,
                            children: [
                              Text(_fmt(v.position), style: AppText.number(12, color: AppColors.textSecondary)),
                              Text(_fmt(dur), style: AppText.number(12, color: AppColors.textSecondary)),
                            ],
                          ),
                        ),
                        const SizedBox(height: 12),
                        Row(
                          mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                          children: [
                            _SpeedChip(speed: _speed, onTap: _cycleSpeed),
                            IconButton(
                              iconSize: 34,
                              onPressed: () => _nudge(-15),
                              icon: const Icon(Icons.replay_10_rounded, color: AppColors.textPrimary),
                            ),
                            GestureDetector(
                              onTap: _toggle,
                              child: Container(
                                width: 68,
                                height: 68,
                                decoration: const BoxDecoration(shape: BoxShape.circle, gradient: AppGradients.button),
                                child: Icon(v.isPlaying ? Icons.pause_rounded : Icons.play_arrow_rounded, color: AppColors.textOnAccent, size: 36),
                              ),
                            ),
                            IconButton(
                              iconSize: 34,
                              onPressed: () => _nudge(15),
                              icon: const Icon(Icons.forward_10_rounded, color: AppColors.textPrimary),
                            ),
                            const SizedBox(width: 44),
                          ],
                        ),
                      ],
                    );
                  },
                ),
            ],
          ),
        ),
      ),
    );
  }
}

class _SpeedChip extends StatelessWidget {
  final double speed;
  final VoidCallback onTap;
  const _SpeedChip({required this.speed, required this.onTap});

  @override
  Widget build(BuildContext context) {
    final label = speed == speed.roundToDouble() ? '${speed.toInt()}x' : '${speed}x';
    return InkWell(
      borderRadius: BorderRadius.circular(AppRadii.chip),
      onTap: onTap,
      child: Container(
        width: 44,
        alignment: Alignment.center,
        padding: const EdgeInsets.symmetric(vertical: 8),
        child: Text(label, style: AppText.number(13, weight: FontWeight.w700, color: AppColors.primary)),
      ),
    );
  }
}
