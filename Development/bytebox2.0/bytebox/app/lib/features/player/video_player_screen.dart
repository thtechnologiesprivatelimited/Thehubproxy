import 'dart:async';
import 'dart:io';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:screen_brightness/screen_brightness.dart';
import 'package:video_player/video_player.dart';

import 'system_volume.dart';

import '../../ads/ads_manager.dart';
import '../../ads/rewarded_gate.dart';
import '../feedback/rating_prompt.dart';
import '../notifications/push_ask.dart';
import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../download/download_manager.dart';
import '../download/save_to_device.dart';
import '../share/share_link.dart';
import '../upload/upload_manager_screen.dart';
import 'playback_store.dart';

// Soft drop-shadow so white controls stay legible over bright video frames
// even in the un-scrimmed centre of the screen (QA BUG_007).
const _iconShadow = [Shadow(color: Colors.black87, blurRadius: 10)];

String _fmtDur(Duration d) {
  final m = d.inMinutes.remainder(60).toString().padLeft(2, '0');
  final s = d.inSeconds.remainder(60).toString().padLeft(2, '0');
  final h = d.inHours;
  return h > 0 ? '$h:$m:$s' : '$m:$s';
}

/// The single video player used everywhere. Two sources:
///   • a ByteBox [file] — full features (720p/original quality, subtitles,
///     resume, download, share link);
///   • a direct [url] (chat/channel attachment) — same controls/gestures, but
///     the file-only extras are hidden since there's no file id behind it.
class VideoPlayerScreen extends ConsumerStatefulWidget {
  final FileItem? file;
  final String? url;

  /// Where a download should fetch from, when that is not [url].
  final String? downloadUrl;
  final String? name;
  final Map<String, String>? headers;

  /// "Keep watching": when set, the player shows an Up-Next card as the video
  /// ends and auto-advances to it. Invoking it pops this player and opens the
  /// next video — through the caller's ad gate, so the pre-roll ads fire on
  /// every transition. Channel videos set this; file/chat playback leaves it
  /// null (no queue there).
  final VoidCallback? onPlayNext;

  /// Title of the next video, shown on the Up-Next card.
  final String? nextLabel;
  const VideoPlayerScreen({super.key, required FileItem this.file})
      : url = null,
        downloadUrl = null,
        name = null,
        headers = null,
        onPlayNext = null,
        nextLabel = null;

  /// [downloadUrl] is the URL a download must use, when it differs from the
  /// one being played. A chat video is PLAYED from a presigned R2 URL (so the
  /// bytes skip the box) but must be DOWNLOADED from the scoped API URL: the
  /// download manager re-resolves and attaches a bearer token, and R2 answers
  /// 400 to a presigned request that also carries authorization.
  const VideoPlayerScreen.url({
    super.key,
    required String this.url,
    required String this.name,
    this.headers,
    this.downloadUrl,
    this.onPlayNext,
    this.nextLabel,
  }) : file = null;

  @override
  ConsumerState<VideoPlayerScreen> createState() => _VideoPlayerScreenState();
}

class _VideoPlayerScreenState extends ConsumerState<VideoPlayerScreen> {
  VideoPlayerController? _controller;
  bool _controlsVisible = true;
  bool _error = false;
  int _aspect = 0; // 0 = fit (contain), 1 = fill (crop), 2 = stretch
  bool _locked = false; // controls locked to prevent accidental touches

  // MX-Player-style vertical/horizontal gestures + centre HUD.
  int _gesture = 0; // 0 none, 1 brightness, 2 volume, 3 seek
  double _brightness = 0.5; // current app brightness (0–1)
  double _volume = 1.0; // current SYSTEM media volume (0–1), read on open
  double _dragStart = 0; // brightness/volume at drag start
  Duration _seekBase = Duration.zero; // position at seek-drag start
  Duration _seekTarget = Duration.zero; // previewed seek target
  Timer? _hudTimer;
  IconData? _hudIcon; // centre HUD (brightness/volume/seek/aspect)
  String _hudText = '';
  double? _hudBar; // 0–1 level bar, or null for text-only HUD
  bool _original = false; // false = 720p /stream, true = original /content (HD)
  bool _hasSub = false; // a caption track exists for this video
  bool _subsOn = false; // captions currently rendered
  bool _subBusy = false; // adding a subtitle (pick/upload) in flight
  ClosedCaptionFile? _capFile; // parsed caption track (cached for toggling)
  double _speed = 1.0;
  double _lastTapDx = 0; // x of the last double-tap, for left/right skip
  bool? _seekForward; // non-null briefly shows the ±10 skip flash
  bool _downloading = false;
  Timer? _hideTimer;
  Timer? _saveTimer;
  bool _watchCounted = false; // one rating-eligible watch per player session
  Timer? _flashTimer;
  Timer? _midrollTimer;
  late FlutterSecureStorage _store;

  // A ByteBox file id backs the file-only extras (quality, subtitles, resume,
  // download, share). null for a direct-URL (chat attachment) source.
  String? get _fileId => widget.file?.id;
  String get _title => widget.file?.name ?? widget.name ?? 'Video';

  @override
  void initState() {
    super.initState();
    _store = ref.read(secureStorageProvider);
    _hasSub = widget.file?.hasSubtitle ?? false;
    ScreenBrightness().application.then((b) {
      if (mounted) _brightness = b;
    }).catchError((_) {});
    // Seed from the real media volume so the HUD and swipe start where the
    // device actually is, and stay in step with the hardware buttons.
    SystemVolume.get().then((v) {
      if (mounted) _volume = v;
    });
    _init();
  }

  // Resolves the playback source + the headers to send with it. For a file this
  // asks the server for a direct-from-R2 URL (bytes bypass the box; no auth
  // header) when supported, else the proxied URL + bearer. A chat attachment
  // (widget.url) plays as-is. Quality: transcoded 720p /stream (default) vs the
  // original /content.
  Future<({String url, Map<String, String>? headers})> _resolvePlayback(ApiClient api) async {
    if (widget.url != null) {
      return (url: widget.url!, headers: widget.headers);
    }
    return api.resolveMediaUrl(widget.file!.id, stream: !_original);
  }

  Future<void> _init() async {
    // No pre-roll. Tapping a video is a navigation action, and an ad thrown up
    // in front of it is exactly the "false claims of streaming content" case
    // AdMob flagged — the user asked for the video, so the video is what opens.
    // Ads on this screen are the mid-roll below and the opt-in download gate.
    final api = ref.read(apiClientProvider);
    final src = await _resolvePlayback(api);
    final c = VideoPlayerController.networkUrl(Uri.parse(src.url), httpHeaders: src.headers ?? const {});
    try {
      await c.initialize();
      if (!mounted) {
        await c.dispose();
        return;
      }
      final id = _fileId;
      if (id != null) {
        final resume = await readResumePosition(_store, id);
        if (resume > Duration.zero && resume < c.value.duration) await c.seekTo(resume);
      }
      await c.play();
      setState(() => _controller = c);
      _scheduleHide();
      // Watch for the end so the Up-Next card can take over (channel videos).
      if (widget.onPlayNext != null) c.addListener(_onTickForEnd);
      _saveTimer ??= Timer.periodic(const Duration(seconds: 5), (_) {
        _persist();
        _maybeCountWatch();
      });
      // Mid-roll cadence scales with the video's length (2026-08-14 channel
      // monetization pass): shorts get NONE (the pre-roll gate already fired;
      // an ad inside a 90-second clip is pure churn), everything else attempts
      // one per third of the runtime, clamped to 3–10 min. Each tick only
      // ATTEMPTS a show — maybeShowInterstitial still enforces the global
      // full-screen gap (3 min default, server-tunable via
      // ads_interstitial_min_sec), so ads can never stack. The original
      // every-minute timer fired over freshly opened content several times a
      // sitting — never go back there.
      final len = c.value.duration;
      if (len >= const Duration(minutes: 3)) {
        var interval = len ~/ 3;
        if (interval < const Duration(minutes: 3)) interval = const Duration(minutes: 3);
        if (interval > const Duration(minutes: 10)) interval = const Duration(minutes: 10);
        _midrollTimer ??= Timer.periodic(interval, (_) => _midroll());
      }
      if (_hasSub) _loadSubtitle();
    } catch (_) {
      await c.dispose();
      if (mounted) setState(() => _error = true);
    }
  }

  ClosedCaptionFile _parseCaptions(String content) =>
      content.trimLeft().startsWith('WEBVTT') ? WebVTTCaptionFile(content) : SubRipCaptionFile(content);

  // Fetches + parses the caption track and turns captions on.
  Future<void> _loadSubtitle() async {
    final id = _fileId;
    if (id == null) return;
    try {
      final content = await ref.read(apiClientProvider).fetchSubtitle(id);
      if (content.trim().isEmpty || !mounted) return;
      final cap = _parseCaptions(content);
      setState(() {
        _capFile = cap;
        _subsOn = true;
      });
      await _controller?.setClosedCaptionFile(Future.value(cap));
    } catch (_) {/* leave captions off */}
  }

  void _toggleCC() {
    if (!_hasSub) {
      _addSubtitle();
      return;
    }
    setState(() => _subsOn = !_subsOn);
    _controller?.setClosedCaptionFile(_subsOn && _capFile != null ? Future.value(_capFile) : null);
    _scheduleHide();
  }

  // Lets the user attach a .srt/.vtt file, uploads it, then shows captions.
  Future<void> _addSubtitle() async {
    final id = _fileId;
    if (id == null) return;
    _hideTimer?.cancel();
    final messenger = ScaffoldMessenger.of(context);
    final res = await FilePicker.platform.pickFiles(type: FileType.custom, allowedExtensions: ['srt', 'vtt']);
    final path = res?.files.single.path;
    if (path == null) {
      _scheduleHide();
      return;
    }
    setState(() => _subBusy = true);
    try {
      final content = await File(path).readAsString();
      await ref.read(apiClientProvider).uploadSubtitle(id, content);
      final cap = _parseCaptions(content);
      if (!mounted) return;
      setState(() {
        _hasSub = true;
        _capFile = cap;
        _subsOn = true;
        _subBusy = false;
      });
      await _controller?.setClosedCaptionFile(Future.value(cap));
      messenger.showSnackBar(const SnackBar(content: Text('Subtitles added')));
    } catch (e) {
      if (mounted) setState(() => _subBusy = false);
      messenger.showSnackBar(SnackBar(content: Text(apiErrorMessage(e, fallback: 'Could not add subtitles'))));
    }
    _scheduleHide();
  }

  /// Re-loads the video at a different quality, preserving position/speed/play.
  Future<void> _switchQuality(bool original) async {
    if (original == _original || _controller == null) {
      _scheduleHide();
      return;
    }
    final old = _controller!;
    final pos = old.value.position;
    final wasPlaying = old.value.isPlaying;
    setState(() {
      _original = original;
      _controller = null; // brief spinner while the new source initialises
    });
    final api = ref.read(apiClientProvider);
    final src = await _resolvePlayback(api);
    final c = VideoPlayerController.networkUrl(Uri.parse(src.url), httpHeaders: src.headers ?? const {});
    try {
      await c.initialize();
      if (!mounted) {
        await c.dispose();
        return;
      }
      if (pos > Duration.zero && pos < c.value.duration) await c.seekTo(pos);
      await c.setPlaybackSpeed(_speed);
      if (_subsOn && _capFile != null) await c.setClosedCaptionFile(Future.value(_capFile));
      if (wasPlaying) await c.play();
      setState(() => _controller = c);
      await old.dispose();
      _scheduleHide();
    } catch (_) {
      await c.dispose();
      if (mounted) setState(() => _controller = old); // revert to the old source
    }
  }

  void _pickQuality() {
    _hideTimer?.cancel();
    showModalBottomSheet<void>(
      context: context,
      backgroundColor: const Color(0xFF1A1D21),
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(16))),
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            for (final opt in const [(false, 'Data saver · 720p'), (true, 'Original')])
              ListTile(
                leading: Icon(_original == opt.$1 ? Icons.check_rounded : Icons.high_quality_outlined,
                    color: _original == opt.$1 ? AppColors.accentCyan : Colors.white70),
                title: Text(opt.$2, style: AppText.body(color: Colors.white)),
                onTap: () {
                  Navigator.pop(ctx);
                  _switchQuality(opt.$1);
                },
              ),
          ],
        ),
      ),
    ).whenComplete(_scheduleHide);
  }

  void _persist() {
    final c = _controller;
    final id = _fileId;
    if (id == null || c == null || !c.value.isInitialized) return;
    saveResumePosition(_store, id, c.value.position, c.value.duration);
  }

  // ── Up-Next (keep-watching) ────────────────────────────────────────────────
  bool _ended = false; // the Up-Next card is showing
  Timer? _autoNextTimer; // countdown to auto-advance
  int _autoNextLeft = 0; // seconds remaining on that countdown
  bool _advancing = false; // one-shot latch: _playNext runs exactly once

  /// Fires on every controller tick (only attached when onPlayNext is set).
  /// Detects the natural end of the video and hands off to the Up-Next card.
  void _onTickForEnd() {
    final c = _controller;
    if (c == null || !c.value.isInitialized || _ended) return;
    // Mid-scrub: a manual seek toward the tail is not a natural end.
    if (_gesture == 3) return;
    // Gate on the controller's own completion signal (VideoEventType.completed),
    // NOT position proximity: the old "within 400ms + paused" heuristic hijacked
    // a deliberate pause on the last frame into an unwanted auto-advance + ad
    // chain. isCompleted is set only on true end-of-stream (a pause at 0:59.8 of
    // a 1:00 clip keeps position != duration, so it stays false).
    if (c.value.isCompleted) _startUpNext();
  }

  void _startUpNext() {
    if (_ended || widget.onPlayNext == null) return;
    _midrollTimer?.cancel(); // no mid-roll behind the end card
    setState(() {
      _ended = true;
      _controlsVisible = true;
      _autoNextLeft = 5;
    });
    _autoNextTimer = Timer.periodic(const Duration(seconds: 1), (t) {
      if (!mounted) {
        t.cancel();
        return;
      }
      setState(() => _autoNextLeft--);
      if (_autoNextLeft <= 0) {
        t.cancel();
        _playNext();
      }
    });
  }

  void _playNext() {
    // One-shot: the card button AND the countdown's final tick both call this,
    // and a tap landing on the same frame the timer fires would pop TWICE —
    // the second pop tears the channel screen off the stack (and leaves the
    // recursive Up-Next context anchored to a dead route). Latch it.
    if (_advancing) return;
    _advancing = true;
    _autoNextTimer?.cancel();
    final next = widget.onPlayNext;
    if (next == null) return;
    // Pop THIS player first, then open the next one so the ad gate runs in the
    // channel context (a fresh player is pushed after the pre-roll chain).
    if (Navigator.of(context).canPop()) Navigator.of(context).pop();
    next();
  }

  void _replay() {
    _autoNextTimer?.cancel();
    final c = _controller;
    setState(() {
      _ended = false;
      _autoNextLeft = 0;
    });
    c?.seekTo(Duration.zero);
    c?.play();
  }

  /// Counts a real watch once, 45s into playback, and lets [RatingPrompt]
  /// decide whether that becomes a store-rating ask.
  ///
  /// 45 seconds rather than "opened the player": someone who bounced off a
  /// video in five seconds is the last person to ask for a rating, and the
  /// whole value of the Play in-app review quota is spending it on a good
  /// moment. Fires while the video is still playing, not from dispose(), so the
  /// sheet lands on content the user is enjoying instead of over their Back
  /// gesture.
  void _maybeCountWatch() {
    if (_watchCounted) return;
    final c = _controller;
    if (c == null || c.value.position < const Duration(seconds: 45)) return;
    _watchCounted = true;
    unawaited(_afterRealWatch());
  }

  /// 45 seconds into a video is the app's highest-value moment, and two asks
  /// compete for it. Permission outranks rating — reach caps every
  /// re-engagement rail, while a rating can wait for the next watch — so the
  /// push ask goes first and the rating prompt only runs when no sheet was
  /// shown. PushAsk's own caps make this a no-op for anyone already settled.
  Future<void> _afterRealWatch() async {
    if (!mounted) return;
    final ask = await PushAsk.maybeAsk(context, ref, trigger: PushAskTrigger.videoWatched);
    // shown OR converted = UI just appeared (sheet, maybe the OS dialog too).
    // One interruption per moment — the rating ask waits for the next watch.
    // granted/skipped = nothing appeared, so the rating prompt may run.
    if (ask == PushAskOutcome.shown || ask == PushAskOutcome.converted) return;
    unawaited(RatingPrompt.onContentWatched(ref));
  }

  void _cycleSpeed() {
    final next = nextSpeed(_speed);
    _controller?.setPlaybackSpeed(next);
    setState(() => _speed = next);
    _scheduleHide();
  }

  // Briefly shows the ±10s skip indicator after a double-tap.
  void _flashSeek(bool forward) {
    setState(() => _seekForward = forward);
    _flashTimer?.cancel();
    _flashTimer = Timer(const Duration(milliseconds: 650), () {
      if (mounted) setState(() => _seekForward = null);
    });
  }

  // Queues the original video for download, behind the rewarded OPT-IN — the
  // ad is offered, never sprung: an ad that opens straight off the download
  // button is an ad mistaken for a download link (the AdMob Site Behavior
  // strike). The gallery-permission pre-check is gone with the old in-screen
  // fetch: DownloadManager publishes via MediaStore, which needs none.
  Future<void> _download() async {
    if (_downloading) return;
    final messenger = ScaffoldMessenger.of(context);
    await showRewardedOptIn(
      context,
      title: 'Watch an ad to download',
      message: 'Play a short video ad and the download starts right after.',
      cta: 'Watch ad',
      placement: 'video_download',
      proceed: () => unawaited(_runDownload(messenger)),
    );
  }

  /// Hands the video to the shared DownloadManager instead of fetching it here.
  ///
  /// This screen used to stream to a temp file itself and save via PhotoManager,
  /// which worked but was invisible: a video downloaded from a chat or channel
  /// never appeared in Transfers → Download, so there was no progress to watch,
  /// nothing to retry if it failed, and closing the player killed the transfer.
  /// The manager owns its queue independently of any screen, and publishes video
  /// to the Gallery through MediaStore — the same destination as before.
  Future<void> _runDownload(ScaffoldMessengerState messenger) async {
    if (!mounted || _downloading) return;
    setState(() => _downloading = true);
    final id = _fileId;
    ref.read(downloadManagerProvider.notifier).enqueue([
      DownloadRequest(
        name: _title,
        // An owned file downloads by id; a chat/channel attachment arrives as a
        // scoped URL and is fetched that way, with the manager applying fresh
        // auth on each attempt rather than reusing this screen's headers.
        fileId: id ?? widget.downloadUrl ?? widget.url ?? _title,
        url: id == null ? (widget.downloadUrl ?? widget.url) : null,
        scope: id == null ? DownloadScope.url : DownloadScope.owned,
        kind: 'video',
        // Derived from the name, not hardcoded. Every video was declared
        // video/mp4 regardless of what it was, so an .avi or .mkv reached
        // MediaStore with a mime its extension contradicts — the insert is
        // refused and the transfer dies at the save step, after the bytes have
        // already been fetched.
        mime: guessMime(_title),
      ),
    ]);
    // Hide any previous one and cap this one. Snackbars queue, and this path had
    // neither guard: two or three downloads left the bar apparently pinned to
    // the screen, each queued message waiting out the one before it. "Downloading…"
    // also never resolved — the manager owns the outcome and reports it in the
    // Transfer List, so this says where to look rather than narrating progress
    // it cannot see.
    // clearSnackBars, not hideCurrentSnackBar. Hiding dismisses the one on
    // screen and then plays the NEXT queued one, so a backlog from repeated
    // taps reads as a bar that never leaves — each dismissal simply promotes
    // its successor. Clearing empties the queue so exactly one is shown.
    messenger.clearSnackBars();
    // Closed on an explicit timer rather than trusting `duration`.
    //
    // The bar sat on screen unchanged for at least seven seconds with a
    // three-second duration set, so its auto-dismiss timer was never firing —
    // clearing the queue in the same frame as showing leaves the new entry's
    // animation in a state where Flutter never schedules it. Holding the
    // controller and closing it ourselves does not depend on that.
    final bar = messenger.showSnackBar(SnackBar(
      content: const Text('Added to your downloads'),
      duration: const Duration(seconds: 3),
      action: SnackBarAction(
        label: 'View',
        onPressed: () => Navigator.of(context).push(
          MaterialPageRoute(builder: (_) => const UploadManagerScreen()),
        ),
      ),
    ));
    Timer(const Duration(seconds: 3), () {
      try {
        bar.close();
      } catch (_) {/* already gone */}
    });
    // The queue owns the transfer from here, so the button returns to its idle
    // state rather than pretending this screen is still doing the work.
    if (mounted) setState(() => _downloading = false);
    _scheduleHide();
  }

  void _scheduleHide() {
    _hideTimer?.cancel();
    _hideTimer = Timer(const Duration(seconds: 3), () {
      if (mounted && (_controller?.value.isPlaying ?? false)) setState(() => _controlsVisible = false);
    });
  }

  void _toggleControls() {
    setState(() => _controlsVisible = !_controlsVisible);
    if (_controlsVisible) _scheduleHide();
  }

  void _togglePlay() {
    final c = _controller;
    if (c == null) return;
    c.value.isPlaying ? c.pause() : c.play();
    _scheduleHide();
  }

  /// Skips [seconds] (negative to rewind), clamped to the clip bounds.
  void _seekBy(int seconds) {
    final c = _controller;
    if (c == null || !c.value.isInitialized) return;
    final target = c.value.position + Duration(seconds: seconds);
    final dur = c.value.duration;
    c.seekTo(target < Duration.zero ? Duration.zero : (target > dur ? dur : target));
    _scheduleHide();
  }

  static const _aspectLabels = ['Fit', 'Fill', 'Stretch'];

  void _toggleFit() {
    setState(() => _aspect = (_aspect + 1) % 3);
    _flashHud(Icons.aspect_ratio_rounded, _aspectLabels[_aspect]);
    _scheduleHide();
  }

  // ── MX-Player-style gestures ───────────────────────────────────────────────

  /// Shows the centre HUD (icon + text, optional level bar) and auto-hides it.
  void _flashHud(IconData icon, String text, {double? bar, bool persist = false}) {
    _hudTimer?.cancel();
    setState(() {
      _hudIcon = icon;
      _hudText = text;
      _hudBar = bar;
    });
    if (!persist) {
      _hudTimer = Timer(const Duration(milliseconds: 700), () {
        if (mounted) setState(() => _hudIcon = null);
      });
    }
  }

  void _onVDragStart(DragStartDetails d) {
    if (_locked) return;
    final w = MediaQuery.of(context).size.width;
    // Left half = brightness, right half = volume (MX Player convention).
    _gesture = d.localPosition.dx < w * 0.5 ? 1 : 2;
    _dragStart = _gesture == 1 ? _brightness : _volume;
  }

  void _onVDragUpdate(DragUpdateDetails d) {
    if (_gesture != 1 && _gesture != 2) return;
    final h = MediaQuery.of(context).size.height;
    // Drag up (negative dy) increases; a full-height swipe = full range.
    _dragStart = (_dragStart - d.primaryDelta! / (h * 0.7)).clamp(0.0, 1.0);
    if (_gesture == 1) {
      _brightness = _dragStart;
      ScreenBrightness().setApplicationScreenBrightness(_brightness).ignore();
      _flashHud(_brightness < 0.5 ? Icons.brightness_low_rounded : Icons.brightness_high_rounded,
          '${(_brightness * 100).round()}%',
          bar: _brightness, persist: true);
    } else {
      _volume = _dragStart;
      // Move the real media volume, so this matches the hardware buttons.
      SystemVolume.set(_volume);
      _flashHud(_volume == 0 ? Icons.volume_off_rounded : Icons.volume_up_rounded,
          '${(_volume * 100).round()}%',
          bar: _volume, persist: true);
    }
  }

  void _onVDragEnd(DragEndDetails d) {
    _gesture = 0;
    _hudTimer = Timer(const Duration(milliseconds: 400), () {
      if (mounted) setState(() => _hudIcon = null);
    });
  }

  void _onHDragStart(DragStartDetails d) {
    final c = _controller;
    if (_locked || c == null || !c.value.isInitialized) return;
    _gesture = 3;
    _seekBase = c.value.position;
    _seekTarget = _seekBase;
  }

  void _onHDragUpdate(DragUpdateDetails d) {
    final c = _controller;
    if (_gesture != 3 || c == null) return;
    final w = MediaQuery.of(context).size.width;
    final dur = c.value.duration;
    // A full-width swipe scrubs ~90 seconds.
    final deltaSec = (d.primaryDelta! / w) * 90;
    var t = _seekTarget + Duration(milliseconds: (deltaSec * 1000).round());
    if (t < Duration.zero) t = Duration.zero;
    if (t > dur) t = dur;
    _seekTarget = t;
    final diff = _seekTarget - _seekBase;
    final sign = diff.isNegative ? '−' : '+';
    _flashHud(Icons.fast_forward_rounded, '${_fmtDur(_seekTarget)}  [$sign${_fmtDur(diff.abs())}]', persist: true);
  }

  void _onHDragEnd(DragEndDetails d) {
    if (_gesture == 3) _controller?.seekTo(_seekTarget);
    _gesture = 0;
    _hudTimer = Timer(const Duration(milliseconds: 300), () {
      if (mounted) setState(() => _hudIcon = null);
    });
    _scheduleHide();
  }

  void _toggleLock() {
    setState(() {
      _locked = !_locked;
      _controlsVisible = true; // reveal the (un)lock affordance immediately
    });
    _scheduleHide();
  }

  void _share() {
    final f = widget.file;
    if (f == null) return; // attachments have no shareable file link
    createAndShareLink(
      ref: ref,
      file: f,
      messenger: ScaffoldMessenger.of(context),
      context: context,
      origin: shareOriginFrom(context),
    );
    _scheduleHide();
  }

  // Mid-roll interstitial: pause playback, show an ad, resume when it's
  // dismissed. Goes through the gap-gated path — it no longer bypasses the
  // global spacing — so playback simply continues when the gap hasn't elapsed.
  void _midroll() {
    final c = _controller;
    if (c == null || !c.value.isPlaying) return;
    c.pause();
    final shown = AdsManager.instance.maybeShowInterstitial(
      placement: 'video_midroll',
      onDismiss: () {
        if (mounted) _controller?.play();
      },
    );
    if (!shown) c.play(); // nothing to show — never leave the video paused
  }

  @override
  void dispose() {
    _hideTimer?.cancel();
    _saveTimer?.cancel();
    _flashTimer?.cancel();
    _midrollTimer?.cancel();
    _autoNextTimer?.cancel();
    _hudTimer?.cancel();
    ScreenBrightness().resetApplicationScreenBrightness().ignore(); // restore system brightness
    _persist();
    _controller?.removeListener(_onTickForEnd);
    _controller?.dispose();
    // No ad on the way out. Firing one from dispose() means Back opens an ad
    // instead of returning the user to their files — an ad in the place of a
    // navigation control, which is the Site Behavior: Navigation violation.
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = _controller;
    return Scaffold(
      backgroundColor: AppColors.videoBlack,
      body: GestureDetector(
        onTap: _toggleControls,
        // Vertical drag: brightness (left half) / volume (right half).
        onVerticalDragStart: _locked ? null : _onVDragStart,
        onVerticalDragUpdate: _locked ? null : _onVDragUpdate,
        onVerticalDragEnd: _locked ? null : _onVDragEnd,
        // Horizontal drag: scrub with a live preview (seek on release).
        onHorizontalDragStart: _locked ? null : _onHDragStart,
        onHorizontalDragUpdate: _locked ? null : _onHDragUpdate,
        onHorizontalDragEnd: _locked ? null : _onHDragEnd,
        // Double-tap the left/right third to skip back/forward 10s (YouTube-style).
        onDoubleTapDown: _locked ? null : (d) => _lastTapDx = d.localPosition.dx,
        onDoubleTap: _locked
            ? null
            : () {
                final w = MediaQuery.of(context).size.width;
                if (_lastTapDx < w * 0.4) {
                  _seekBy(-10);
                  _flashSeek(false);
                } else if (_lastTapDx > w * 0.6) {
                  _seekBy(10);
                  _flashSeek(true);
                } else {
                  _togglePlay();
                }
              },
        child: Stack(
          fit: StackFit.expand,
          children: [
            if (c != null && c.value.isInitialized)
              _aspect == 2
                  // Stretch: fill the screen ignoring aspect ratio.
                  ? SizedBox.expand(
                      child: FittedBox(
                        fit: BoxFit.fill,
                        child: SizedBox(width: c.value.size.width, height: c.value.size.height, child: VideoPlayer(c)),
                      ),
                    )
                  : _aspect == 1
                      // Fill/crop: cover the screen, cropping overflow.
                      ? ClipRect(
                          child: SizedBox.expand(
                            child: FittedBox(
                              fit: BoxFit.cover,
                              child: SizedBox(width: c.value.size.width, height: c.value.size.height, child: VideoPlayer(c)),
                            ),
                          ),
                        )
                      // Fit/contain: whole frame, letterboxed.
                      : Center(child: AspectRatio(aspectRatio: c.value.aspectRatio, child: VideoPlayer(c)))
            else if (_error)
              Center(child: Text('Could not play this video', style: AppText.body(color: AppColors.textSecondary)))
            else
              Center(child: CircularProgressIndicator(color: AppColors.accentCyan)),

            // Dim when paused — scoped to the controller value, not a per-frame setState.
            if (c != null)
              ValueListenableBuilder<VideoPlayerValue>(
                valueListenable: c,
                builder: (_, value, _) => value.isPlaying
                    ? const SizedBox.shrink()
                    : Container(color: Colors.black.withValues(alpha: 0.12)),
              ),

            // Captions — stay visible even when the controls auto-hide.
            if (c != null && _subsOn)
              Positioned(
                left: 16,
                right: 16,
                bottom: 84,
                child: ValueListenableBuilder<VideoPlayerValue>(
                  valueListenable: c,
                  builder: (_, v, _) {
                    final text = v.caption.text;
                    if (text.isEmpty) return const SizedBox.shrink();
                    return Center(
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                        decoration: BoxDecoration(color: Colors.black.withValues(alpha: 0.62), borderRadius: BorderRadius.circular(6)),
                        child: Text(text, textAlign: TextAlign.center, style: const TextStyle(color: Colors.white, fontSize: 16, height: 1.3)),
                      ),
                    );
                  },
                ),
              ),

            // Double-tap skip flash (±10s), shown briefly on either side.
            if (_seekForward != null)
              Align(
                alignment: _seekForward! ? Alignment.centerRight : Alignment.centerLeft,
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 44),
                  child: Container(
                    padding: const EdgeInsets.all(14),
                    decoration: BoxDecoration(shape: BoxShape.circle, color: Colors.black.withValues(alpha: 0.45)),
                    child: Icon(_seekForward! ? Icons.forward_10_rounded : Icons.replay_10_rounded, color: Colors.white, size: 40),
                  ),
                ),
              ),

            // Centre HUD for brightness / volume / seek / aspect gestures.
            if (_hudIcon != null) Center(child: _GestureHud(icon: _hudIcon!, text: _hudText, bar: _hudBar)),

            AnimatedOpacity(
              opacity: _controlsVisible ? 1 : 0,
              duration: AppDur.standard,
              child: IgnorePointer(
                ignoring: !_controlsVisible,
                child: _Controls(
                  title: _title,
                  canCaption: _fileId != null,
                  canShare: widget.file != null,
                  controller: c,
                  speed: _speed,
                  fill: _aspect != 0,
                  locked: _locked,
                  original: _original,
                  hasStream: widget.file?.hasStream ?? false,
                  hasSubtitle: _hasSub,
                  subsOn: _subsOn,
                  subBusy: _subBusy,
                  onCC: _toggleCC,
                  downloading: _downloading,
                  onDownload: _download,
                  onSpeedTap: _cycleSpeed,
                  onBack: () => Navigator.of(context).maybePop(),
                  onShare: _share,
                  onPlayPause: _togglePlay,
                  onSeekBy: _seekBy,
                  onToggleFit: _toggleFit,
                  onToggleLock: _toggleLock,
                  onQualityTap: _pickQuality,
                  onSeek: (v) {
                    final dur = c?.value.duration ?? Duration.zero;
                    c?.seekTo(dur * v);
                    _scheduleHide();
                  },
                ),
              ),
            ),
            // Up-Next card: the keep-watching hand-off. Sits above the controls
            // so its buttons win the tap.
            if (_ended && widget.onPlayNext != null)
              _UpNextCard(
                label: widget.nextLabel,
                secondsLeft: _autoNextLeft,
                onPlayNext: _playNext,
                onReplay: _replay,
              ),
          ],
        ),
      ),
    );
  }
}

/// End-of-video "Up Next" card: dims the finished frame, names the next video,
/// and auto-advances after a short countdown. "Play next" runs the caller's ad
/// gate; "Replay" restarts the current clip.
class _UpNextCard extends StatelessWidget {
  final String? label;
  final int secondsLeft;
  final VoidCallback onPlayNext;
  final VoidCallback onReplay;
  const _UpNextCard({
    required this.label,
    required this.secondsLeft,
    required this.onPlayNext,
    required this.onReplay,
  });

  @override
  Widget build(BuildContext context) {
    return Positioned.fill(
      child: Container(
        color: Colors.black.withValues(alpha: 0.72),
        alignment: Alignment.center,
        padding: const EdgeInsets.symmetric(horizontal: 28),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text('UP NEXT',
                style: TextStyle(
                    color: Colors.white70,
                    fontSize: 12,
                    fontWeight: FontWeight.w700,
                    letterSpacing: 1.5)),
            const SizedBox(height: 10),
            if (label != null && label!.isNotEmpty)
              Text(label!,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  textAlign: TextAlign.center,
                  style: const TextStyle(
                      color: Colors.white,
                      fontSize: 17,
                      fontWeight: FontWeight.w600)),
            const SizedBox(height: 20),
            ElevatedButton.icon(
              onPressed: onPlayNext,
              style: ElevatedButton.styleFrom(
                backgroundColor: Colors.white,
                foregroundColor: Colors.black,
                padding: const EdgeInsets.symmetric(horizontal: 26, vertical: 13),
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(30)),
              ),
              icon: const Icon(Icons.play_arrow_rounded, size: 22),
              label: Text(secondsLeft > 0 ? 'Play next  ·  $secondsLeft' : 'Play next',
                  style: const TextStyle(fontWeight: FontWeight.w700)),
            ),
            const SizedBox(height: 6),
            TextButton.icon(
              onPressed: onReplay,
              icon: const Icon(Icons.replay_rounded, size: 18, color: Colors.white70),
              label: const Text('Replay', style: TextStyle(color: Colors.white70)),
            ),
          ],
        ),
      ),
    );
  }
}

class _Controls extends StatelessWidget {
  final String title;
  final bool canCaption;
  final bool canShare;
  final VideoPlayerController? controller;
  final double speed;
  final bool fill;
  final bool locked;
  final bool original;
  final bool hasStream;
  final bool hasSubtitle;
  final bool subsOn;
  final bool subBusy;
  final VoidCallback onCC;
  final bool downloading;
  final VoidCallback onDownload;
  final VoidCallback onSpeedTap;
  final VoidCallback onBack;
  final VoidCallback onShare;
  final VoidCallback onPlayPause;
  final ValueChanged<int> onSeekBy;
  final VoidCallback onToggleFit;
  final VoidCallback onToggleLock;
  final VoidCallback onQualityTap;
  final ValueChanged<double> onSeek;

  const _Controls({
    required this.title,
    required this.canCaption,
    required this.canShare,
    required this.controller,
    required this.speed,
    required this.fill,
    required this.locked,
    required this.original,
    required this.hasStream,
    required this.hasSubtitle,
    required this.subsOn,
    required this.subBusy,
    required this.onCC,
    required this.downloading,
    required this.onDownload,
    required this.onSpeedTap,
    required this.onBack,
    required this.onShare,
    required this.onPlayPause,
    required this.onSeekBy,
    required this.onToggleFit,
    required this.onToggleLock,
    required this.onQualityTap,
    required this.onSeek,
  });

  @override
  Widget build(BuildContext context) {
    final c = controller;
    // Locked: hide every control except a single unlock button, so accidental
    // touches can't seek/pause/exit (QA BUG_009 screen lock).
    if (locked) {
      return SafeArea(
        child: Align(
          alignment: Alignment.centerLeft,
          child: Padding(
            padding: const EdgeInsets.only(left: 12),
            child: IconButton(
              onPressed: onToggleLock,
              tooltip: 'Unlock',
              icon: Container(
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(shape: BoxShape.circle, color: Colors.black.withValues(alpha: 0.4)),
                child: const Icon(Icons.lock_rounded, color: Colors.white, size: 22, shadows: _iconShadow),
              ),
            ),
          ),
        ),
      );
    }
    return Stack(
      children: [
        // Contrast scrims so the (white) controls stay legible over any video
        // frame — including bright scenes (QA BUG_007).
        Positioned(
          top: 0,
          left: 0,
          right: 0,
          height: 140,
          child: Container(
            decoration: const BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                colors: [Color(0x8C000000), Color(0x00000000)],
              ),
            ),
          ),
        ),
        Positioned(
          bottom: 0,
          left: 0,
          right: 0,
          height: 160,
          child: Container(
            decoration: const BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.bottomCenter,
                end: Alignment.topCenter,
                colors: [Color(0x99000000), Color(0x00000000)],
              ),
            ),
          ),
        ),
        SafeArea(
          child: Column(
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(4, 8, 12, 0),
                child: Row(
                  children: [
                    IconButton(onPressed: onBack, tooltip: 'Close', icon: const Icon(Icons.arrow_back_rounded, color: Colors.white, size: 26, shadows: _iconShadow)),
                    Expanded(child: Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.title(color: Colors.white).copyWith(shadows: _iconShadow))),
                    if (canCaption)
                      IconButton(
                        onPressed: subBusy ? null : onCC,
                        tooltip: hasSubtitle ? (subsOn ? 'Hide captions' : 'Show captions') : 'Add subtitles',
                        icon: subBusy
                            ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                            : Icon(
                                !hasSubtitle
                                    ? Icons.subtitles_off_outlined
                                    : (subsOn ? Icons.closed_caption_rounded : Icons.closed_caption_disabled_outlined),
                                color: Colors.white,
                                size: 22,
                                shadows: _iconShadow,
                              ),
                      ),
                    IconButton(
                      onPressed: onToggleLock,
                      tooltip: 'Lock',
                      icon: const Icon(Icons.lock_open_rounded, color: Colors.white, size: 22, shadows: _iconShadow),
                    ),
                    IconButton(
                      onPressed: onToggleFit,
                      tooltip: fill ? 'Fit' : 'Fill',
                      icon: Icon(fill ? Icons.fit_screen_rounded : Icons.crop_free_rounded, color: Colors.white, size: 22, shadows: _iconShadow),
                    ),
                    if (hasStream)
                      GestureDetector(
                        onTap: onQualityTap,
                        child: Container(
                          margin: const EdgeInsets.symmetric(horizontal: 4),
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                          decoration: BoxDecoration(
                            color: Colors.white.withValues(alpha: 0.16),
                            borderRadius: BorderRadius.circular(8),
                          ),
                          child: Text(
                            original ? 'HD' : '720p',
                            style: AppText.number(13, weight: FontWeight.w700, color: Colors.white),
                          ),
                        ),
                      ),
                    GestureDetector(
                      onTap: onSpeedTap,
                      child: Container(
                        margin: const EdgeInsets.symmetric(horizontal: 4),
                        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                        decoration: BoxDecoration(
                          color: Colors.white.withValues(alpha: 0.16),
                          borderRadius: BorderRadius.circular(8),
                        ),
                        child: Text(
                          speed == speed.roundToDouble() ? '${speed.toInt()}x' : '${speed}x',
                          style: AppText.number(13, weight: FontWeight.w700, color: Colors.white),
                        ),
                      ),
                    ),
                    PopupMenuButton<String>(
                      icon: downloading
                          ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                          : const Icon(Icons.more_vert_rounded, color: Colors.white, size: 22, shadows: _iconShadow),
                      color: const Color(0xFF1A1D21),
                      onSelected: (v) => v == 'download' ? onDownload() : onShare(),
                      itemBuilder: (_) => [
                        const PopupMenuItem(
                          value: 'download',
                          child: Row(children: [Icon(Icons.download_rounded, size: 20, color: Colors.white), SizedBox(width: 12), Text('Download', style: TextStyle(color: Colors.white))]),
                        ),
                        if (canShare)
                          const PopupMenuItem(
                            value: 'share',
                            child: Row(children: [Icon(Icons.ios_share_rounded, size: 20, color: Colors.white), SizedBox(width: 12), Text('Share link', style: TextStyle(color: Colors.white))]),
                          ),
                      ],
                    ),
                  ],
                ),
              ),
              const Spacer(),
              if (c != null)
                ValueListenableBuilder<VideoPlayerValue>(
                  valueListenable: c,
                  builder: (_, v, _) => Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      IconButton(
                        onPressed: () => onSeekBy(-10),
                        tooltip: 'Back 10s',
                        icon: const Icon(Icons.replay_10_rounded, color: Colors.white, size: 38, shadows: _iconShadow),
                      ),
                      const SizedBox(width: 20),
                      GestureDetector(
                        onTap: onPlayPause,
                        child: Container(
                          width: 64,
                          height: 64,
                          decoration: BoxDecoration(
                            shape: BoxShape.circle,
                            color: Colors.black.withValues(alpha: 0.4),
                            border: Border.all(color: Colors.white.withValues(alpha: 0.8), width: 1.5),
                          ),
                          child: Icon(v.isPlaying ? Icons.pause_rounded : Icons.play_arrow_rounded, color: Colors.white, size: 34),
                        ),
                      ),
                      const SizedBox(width: 20),
                      IconButton(
                        onPressed: () => onSeekBy(10),
                        tooltip: 'Forward 10s',
                        icon: const Icon(Icons.forward_10_rounded, color: Colors.white, size: 38, shadows: _iconShadow),
                      ),
                    ],
                  ),
                ),
              const Spacer(),
              if (c != null)
                ValueListenableBuilder<VideoPlayerValue>(
                  valueListenable: c,
                  builder: (_, v, _) {
                    final pos = v.position;
                    final dur = v.duration;
                    final progress = dur.inMilliseconds == 0 ? 0.0 : (pos.inMilliseconds / dur.inMilliseconds).clamp(0.0, 1.0);
                    return Padding(
                      padding: const EdgeInsets.fromLTRB(16, 0, 16, 14),
                      child: Row(
                        children: [
                          Text(_fmtDur(pos), style: AppText.number(12, color: Colors.white)),
                          Expanded(
                            child: SliderTheme(
                              data: SliderThemeData(
                                trackHeight: 3,
                                activeTrackColor: AppColors.accentCyan,
                                inactiveTrackColor: Colors.white.withValues(alpha: 0.28),
                                thumbColor: Colors.white,
                                overlayColor: Colors.white.withValues(alpha: 0.2),
                                thumbShape: const RoundSliderThumbShape(enabledThumbRadius: 6),
                              ),
                              child: Slider(value: progress, onChanged: onSeek),
                            ),
                          ),
                          Text(_fmtDur(dur), style: AppText.number(12, color: Colors.white70)),
                        ],
                      ),
                    );
                  },
                ),
            ],
          ),
        ),
      ],
    );
  }
}

/// Centre heads-up display for the MX-Player-style gestures: an icon, a value
/// label, and an optional 0–1 level bar (brightness/volume).
class _GestureHud extends StatelessWidget {
  final IconData icon;
  final String text;
  final double? bar;
  const _GestureHud({required this.icon, required this.text, this.bar});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 14),
      decoration: BoxDecoration(color: Colors.black.withValues(alpha: 0.6), borderRadius: BorderRadius.circular(12)),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, color: Colors.white, size: 34),
          const SizedBox(height: 8),
          Text(text, style: const TextStyle(color: Colors.white, fontSize: 15, fontWeight: FontWeight.w600)),
          if (bar != null) ...[
            const SizedBox(height: 8),
            SizedBox(
              width: 120,
              child: ClipRRect(
                borderRadius: BorderRadius.circular(3),
                child: LinearProgressIndicator(
                  value: bar,
                  minHeight: 4,
                  backgroundColor: Colors.white24,
                  valueColor: const AlwaysStoppedAnimation(Colors.white),
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }
}
