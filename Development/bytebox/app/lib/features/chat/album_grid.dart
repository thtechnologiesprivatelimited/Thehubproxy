import 'dart:async';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/foundation.dart' show visibleForTesting;
import 'package:flutter/material.dart';

import '../../core/api_client.dart';
import '../../ads/ads_manager.dart';
import '../../core/models.dart';
import '../download/save_to_device.dart';
import 'attachment_open.dart';
import 'tg_theme.dart';

typedef FileUrlBuilder = String Function(String fileId);

/// A video poster thumbnail that loads reliably. It resolves auth headers itself
/// BEFORE issuing the request — so it never fires a header-less request that
/// 401s and gets cached permanently (the header-timing bug) — and it retries a
/// not-yet-ready poster for a short while, since the transcode worker produces
/// the poster a few seconds after upload. This makes thumbnails appear and
/// persist across chats, groups, channels, and app restarts.
class VideoPoster extends StatefulWidget {
  final String url;
  final ApiClient api;
  final Widget fallback; // shown until headers resolve / while (re)loading / on final failure
  final double? width;
  final double? height;
  final BoxFit fit;

  /// Presigned poster URL from the post payload (Attachment.posterUrl). When
  /// given, the tile fetches it IMMEDIATELY — no resolve round trip, which is
  /// what left feeds full of black play-badge placeholders. A load failure
  /// falls back to the normal resolve path, so a stale presign self-heals.
  final String? directUrl;
  const VideoPoster({
    super.key,
    required this.url,
    required this.api,
    required this.fallback,
    this.width,
    this.height,
    this.fit = BoxFit.cover,
    this.directUrl,
  });

  @override
  State<VideoPoster> createState() => _VideoPosterState();
}

class _VideoPosterState extends State<VideoPoster> {
  String? _imageUrl; // resolved fetch target — null until resolved (no request before then)
  Map<String, String>? _headers; // empty for a direct-R2 URL, bearer for the proxied fallback
  int _attempt = 0; // bumps the cache key so a retry bypasses a cached 401/404
  Timer? _retry;

  static const _maxAttempts = 6;

  @override
  void initState() {
    super.initState();
    // A server-supplied presigned URL needs no resolve — paint on frame one.
    final direct = widget.directUrl;
    if (direct != null && direct.isNotEmpty) {
      _imageUrl = direct;
      _headers = const {};
      return;
    }
    _resolve();
  }

  /// Resolve the poster to a direct-from-R2 URL when the server supports it, so
  /// the bytes stream straight from R2 instead of proxying through (and queuing
  /// behind other posters on) the API box — the thumbnail-latency win. Cached, so
  /// scrolling the same poster back into view doesn't re-presign. Falls back to
  /// the proxied URL + auth headers when resolving isn't available.
  Future<void> _resolve() async {
    try {
      final r = await widget.api.resolveScopedMediaCached(widget.url);
      if (mounted) setState(() {
        _imageUrl = r.url;
        _headers = r.headers ?? const {};
      });
    } catch (_) {
      final h = await widget.api.authHeaders();
      if (mounted) setState(() {
        _imageUrl = widget.url;
        _headers = h;
      });
    }
  }

  @override
  void dispose() {
    _retry?.cancel();
    super.dispose();
  }

  void _scheduleRetry() {
    if (_attempt >= _maxAttempts || _retry != null) return;
    // Back off gently: the poster usually lands within a few seconds of upload.
    _retry = Timer(Duration(seconds: 2 + _attempt), () {
      _retry = null;
      if (mounted) {
        setState(() => _attempt++);
        _resolve(); // a not-ready poster may have landed since — re-resolve too
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final img = _imageUrl;
    if (img == null) return widget.fallback; // wait for resolve — never issue a header-less request
    return CachedNetworkImage(
      imageUrl: img,
      httpHeaders: _headers,
      // Cache under the CANONICAL poster URL (not the ever-changing presigned
      // URL), so the disk cache stays a hit across resolves and app restarts.
      cacheKey: '${widget.url}#$_attempt',
      width: widget.width,
      height: widget.height,
      fit: widget.fit,
      fadeInDuration: const Duration(milliseconds: 150),
      placeholder: (_, _) => widget.fallback,
      errorWidget: (_, _, _) {
        WidgetsBinding.instance.addPostFrameCallback((_) => _scheduleRetry());
        return widget.fallback;
      },
    );
  }
}

/// Dark placeholder tile with a camera glyph, shown while a video poster loads
/// or if it never becomes available.
Widget videoPosterFallback({double? width, double? height, double iconSize = 30}) => Container(
      width: width,
      height: height,
      color: const Color(0xFF1C2733),
      alignment: Alignment.center,
      child: Icon(Icons.videocam_rounded, color: Colors.white38, size: iconSize),
    );

/// Telegram-style play badge (translucent disc + white triangle) laid over a
/// video poster. Reused by the album mosaic and the single-video bubbles.
Widget videoPlayBadge({double diameter = 52}) => Container(
      width: diameter,
      height: diameter,
      decoration: const BoxDecoration(color: Color(0x66000000), shape: BoxShape.circle),
      child: Icon(Icons.play_arrow_rounded, color: Colors.white, size: diameter * 0.62),
    );

/// Translucent "m:ss" pill laid over a video poster, Telegram/YouTube-style.
/// Returns an empty box when [label] is null so callers can drop it into a
/// Stack unconditionally — a video whose duration was never probed simply
/// shows no pill rather than a misleading "0:00".
Widget videoDurationBadge(String? label, {double fontSize = 11}) => label == null
    ? const SizedBox.shrink()
    : Container(
        padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1.5),
        decoration: BoxDecoration(color: const Color(0x99000000), borderRadius: BorderRadius.circular(4)),
        child: Text(label,
            style: TextStyle(color: Colors.white, fontSize: fontSize, fontWeight: FontWeight.w500, height: 1.25)),
      );

/// Telegram-style "video sent as a file" card: a square poster thumbnail with a
/// filename title and "size · EXT" beneath. The thumbnail badge is a working
/// **download** button for recipients (saves the file to the device) and a
/// **play** badge for the sender/owner, who already has the file. Tapping the
/// card streams it in the player.
Widget videoFileCard({
  required Attachment att,
  required String posterUrl,
  required ApiClient api,
  required VoidCallback onTap,
  VoidCallback? onDownload,
  bool mine = false,
  Color? titleColor,
}) {
  final ext = att.name.contains('.') ? att.name.split('.').last.toUpperCase() : '';
  final subtitle = [formatBytes(att.sizeBytes), if (ext.isNotEmpty && ext.length <= 5) ext].join('  ·  ');
  // Recipients get a tappable download arrow; the owner gets a play glyph.
  final showDownload = !mine && onDownload != null;
  final badge = Container(
    width: 40,
    height: 40,
    decoration: const BoxDecoration(color: Color(0x66000000), shape: BoxShape.circle),
    child: Icon(showDownload ? Icons.arrow_downward_rounded : Icons.play_arrow_rounded, color: Colors.white, size: 24),
  );
  return GestureDetector(
    onTap: onTap,
    behavior: HitTestBehavior.opaque,
    child: Padding(
      padding: const EdgeInsets.symmetric(vertical: 3),
      child: Row(mainAxisSize: MainAxisSize.min, children: [
        ClipRRect(
          borderRadius: BorderRadius.circular(10),
          child: Stack(alignment: Alignment.center, children: [
            VideoPoster(
              url: posterUrl,
              directUrl: att.posterUrl,
              api: api,
              width: 88,
              height: 88,
              fallback: videoPosterFallback(width: 88, height: 88),
            ),
            // The download arrow taps through to a real save (recipients only).
            showDownload ? GestureDetector(onTap: onDownload, behavior: HitTestBehavior.opaque, child: badge) : badge,
          ]),
        ),
        const SizedBox(width: 10),
        Flexible(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(att.name, maxLines: 2, overflow: TextOverflow.ellipsis, style: tgText(14.5, color: titleColor ?? Tg.accent, weight: FontWeight.w600, letterSpacing: 0)),
              const SizedBox(height: 3),
              Text(subtitle, style: tgText(12.5, color: Tg.subtitle, letterSpacing: 0)),
            ],
          ),
        ),
      ]),
    ),
  );
}

/// Telegram-style album: lays out the image attachments as a mosaic (2 side-by-
/// side, 3 = one big + two, 4 = 2×2, >4 = 2×2 with a "+N" overlay) and renders
/// any non-image attachments as a chip list beneath it. Tapping an image opens a
/// fullscreen, swipeable pager. Callers use this for `isAlbum` (≥2 attachments);
/// it renders any count safely.
class AlbumGrid extends StatelessWidget {
  final List<Attachment> attachments;
  final FileUrlBuilder urlFor;
  final Map<String, String> headers;
  final double maxWidth;

  /// Optional chip renderer so each screen can reuse its own file-chip look.
  final Widget Function(Attachment)? fileChipBuilder;

  /// Optional widget floated on the last mosaic tile (e.g. a DM time stamp).
  final Widget? overlayOnLastTile;

  /// Scoped poster-URL builder for video tiles (thumbnail). When null, videos
  /// fall back to a dark placeholder tile.
  final FileUrlBuilder? posterFor;

  /// When provided, video taps resolve straight to R2 before playing.
  final ApiClient? api;

  /// When true, videos were sent "as files" — render them as document cards
  /// with a poster thumbnail (Telegram-style) instead of inline mosaic tiles.
  final bool asFile;

  /// Whether these attachments are the viewer's own (sender). Owners see a play
  /// badge on video-file cards; recipients get a working download button.
  final bool mine;

  /// Route video taps through the rewarded opt-in gate before playing. Set by
  /// the CHANNEL post feed only (and never for admins) — private chats and
  /// groups always play directly. Without this the album mosaic was an ad
  /// bypass: single-video posts gated, multi-video posts played free.
  final bool gateVideos;

  const AlbumGrid({
    super.key,
    required this.attachments,
    required this.urlFor,
    required this.headers,
    required this.maxWidth,
    this.fileChipBuilder,
    this.overlayOnLastTile,
    this.posterFor,
    this.api,
    this.asFile = false,
    this.mine = false,
    this.gateVideos = false,
  });

  static const double _gap = 2;

  /// Opens a video, behind the automatic interstitial pre-roll when
  /// [gateVideos] is set (channel feeds only). The player opens strictly
  /// AFTER the ad is dismissed; premium and ad-free builds skip it, and a
  /// genuine no-fill still plays.
  void _openVideo(BuildContext context, Attachment att) {
    if (gateVideos) {
      unawaited(AdsManager.instance.showVideoPreroll(
        placement: 'channel_preroll',
        onReady: () => unawaited(openAttachment(context, url: urlFor(att.id), headers: headers, att: att, api: api)),
      ));
      return;
    }
    unawaited(openAttachment(context, url: urlFor(att.id), headers: headers, att: att, api: api));
  }

  @override
  Widget build(BuildContext context) {
    // Images (and inline videos) drive the mosaic; audio/docs — and videos when
    // sent "as files" — render as cards beneath it.
    final videoInMosaic = !asFile;
    final visuals = attachments.where((a) => a.isImage || (a.kind == FileKind.video && videoInMosaic)).toList();
    final files = attachments.where((a) => !a.isImage && !(a.kind == FileKind.video && videoInMosaic)).toList();

    final children = <Widget>[];
    if (visuals.isNotEmpty) {
      children.add(ClipRRect(borderRadius: BorderRadius.circular(12), child: _mosaic(context, visuals)));
    }
    for (var i = 0; i < files.length; i++) {
      final f = files[i];
      final top = (visuals.isNotEmpty || i > 0) ? 4.0 : 0.0;
      // A video "sent as file" shows a Telegram-style poster card.
      if (f.kind == FileKind.video && posterFor != null && api != null) {
        children.add(Padding(
          padding: EdgeInsets.only(top: top),
          child: videoFileCard(
            att: f,
            posterUrl: posterFor!(f.id),
            api: api!,
            mine: mine,
            onTap: () => _openVideo(context, f),
            onDownload: mine ? null : () => saveAttachmentToDevice(context, fileId: f.id, url: urlFor(f.id), name: f.name, sizeBytes: f.sizeBytes, kind: f.kind),
          ),
        ));
      } else {
        children.add(Padding(
          padding: EdgeInsets.only(top: top),
          child: GestureDetector(
            onTap: () => _openVideo(context, f),
            child: fileChipBuilder?.call(f) ?? _defaultChip(f),
          ),
        ));
      }
    }
    return Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: children);
  }

  Widget _mosaic(BuildContext context, List<Attachment> imgs) {
    final w = maxWidth;
    switch (imgs.length) {
      case 1:
        return _tile(context, imgs, 0, width: w, height: w * 0.72);
      case 2:
        final s = (w - _gap) / 2;
        return Row(children: [
          _tile(context, imgs, 0, width: s, height: s),
          const SizedBox(width: _gap),
          _tile(context, imgs, 1, width: s, height: s),
        ]);
      case 3:
        final big = (w - _gap) * 0.62;
        final small = w - _gap - big;
        final sh = (big - _gap) / 2;
        return Row(children: [
          _tile(context, imgs, 0, width: big, height: big),
          const SizedBox(width: _gap),
          Column(children: [
            _tile(context, imgs, 1, width: small, height: sh),
            const SizedBox(height: _gap),
            _tile(context, imgs, 2, width: small, height: sh),
          ]),
        ]);
      default:
        // 4+ : every image gets a tile. A "+N" badge hid the album behind a
        // number — the pictures were already downloaded and there is nothing to
        // gain by refusing to draw them, while the sender has no way to know
        // which ones the reader never saw.
        //
        // Rows of two or three, never a row of one: a lone full-width tile at
        // the end reads as a separate message rather than part of the album.
        final rows = rowSizes(imgs.length);
        final widgets = <Widget>[];
        var idx = 0;
        for (var r = 0; r < rows.length; r++) {
          final n = rows[r];
          final tw = (w - _gap * (n - 1)) / n;
          final th = tw; // square cells keep every row the same rhythm
          final tiles = <Widget>[];
          for (var c = 0; c < n; c++) {
            if (c > 0) tiles.add(const SizedBox(width: _gap));
            tiles.add(_tile(context, imgs, idx++, width: tw, height: th));
          }
          if (r > 0) widgets.add(const SizedBox(height: _gap));
          widgets.add(Row(mainAxisSize: MainAxisSize.min, children: tiles));
        }
        return Column(mainAxisSize: MainAxisSize.min, children: widgets);
    }
  }

  /// Splits [n] tiles into rows of 3 and 2, never leaving a row of 1.
  ///
  /// 4 becomes 2+2 rather than 3+1, because a single tile on its own line looks
  /// like a stray message under the album instead of part of it.
  @visibleForTesting
  static List<int> rowSizes(int n) {
    final rows = <int>[];
    var left = n;
    while (left > 0) {
      if (left == 4) {
        rows..add(2)..add(2);
        break;
      }
      if (left >= 3) {
        rows.add(3);
        left -= 3;
      } else {
        rows.add(left);
        left = 0;
      }
    }
    return rows;
  }

  Widget _tile(BuildContext context, List<Attachment> vis, int i,
      {required double width, required double height}) {
    final att = vis[i];
    final isVideo = att.kind == FileKind.video;
    final isLast = i == vis.length - 1;
    // Videos show their poster thumbnail; images show themselves.
    final imageUrl = isVideo ? posterFor?.call(att.id) : urlFor(att.id);
    return GestureDetector(
      onTap: () {
        if (isVideo) {
          _openVideo(context, att);
        } else {
          final imgs = vis.where((a) => a.isImage).toList();
          _openViewer(context, imgs, imgs.indexOf(att));
        }
      },
      child: SizedBox(
        width: width,
        height: height,
        child: Stack(
          fit: StackFit.expand,
          children: [
            if (isVideo && imageUrl != null && imageUrl.isNotEmpty && api != null)
              // Video poster: resolves headers + retries a not-ready poster.
              VideoPoster(url: imageUrl, api: api!, fit: BoxFit.cover, fallback: videoPosterFallback(iconSize: 34))
            else if (imageUrl != null && imageUrl.isNotEmpty)
              CachedNetworkImage(
                imageUrl: imageUrl,
                httpHeaders: headers,
                fit: BoxFit.cover,
                placeholder: (_, _) => Container(color: Colors.black12),
                errorWidget: (_, _, _) => Container(
                    color: const Color(0xFF1C2733),
                    child: Icon(isVideo ? Icons.videocam_rounded : Icons.broken_image_outlined, color: Colors.white54)),
              )
            else
              Container(color: const Color(0xFF1C2733), child: const Center(child: Icon(Icons.videocam_rounded, color: Colors.white54))),
            if (isVideo) Center(child: videoPlayBadge(diameter: (width * 0.28).clamp(38.0, 64.0))),
            // Duration, bottom-LEFT: a video sent alone already shows it, so an
            // album tile without it made the same clip look like a still. The
            // right corner belongs to overlayOnLastTile (the DM timestamp).
            if (isVideo)
              Positioned(left: 5, bottom: 5, child: videoDurationBadge(att.durationLabel, fontSize: width < 120 ? 10 : 11)),
            if (overlayOnLastTile != null && isLast) Positioned(right: 6, bottom: 5, child: overlayOnLastTile!),
          ],
        ),
      ),
    );
  }

  Widget _defaultChip(Attachment att) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
        decoration: BoxDecoration(color: Tg.searchBg, borderRadius: BorderRadius.circular(10)),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          Icon(Icons.insert_drive_file_rounded, size: 22, color: Tg.accent),
          const SizedBox(width: 8),
          Flexible(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(att.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(15, weight: FontWeight.w500)),
                Text(formatBytes(att.sizeBytes), style: tgText(13, color: Tg.subtitle)),
              ],
            ),
          ),
        ]),
      );

  void _openViewer(BuildContext context, List<Attachment> imgs, int index) {
    Navigator.of(context).push(MaterialPageRoute(
      builder: (_) => _AlbumViewer(images: imgs, urlFor: urlFor, headers: headers, initialIndex: index),
    ));
  }
}

/// Fullscreen swipeable viewer over an album's images (pinch-zoom per page).
class _AlbumViewer extends StatefulWidget {
  final List<Attachment> images;
  final FileUrlBuilder urlFor;
  final Map<String, String> headers;
  final int initialIndex;
  const _AlbumViewer({required this.images, required this.urlFor, required this.headers, required this.initialIndex});

  @override
  State<_AlbumViewer> createState() => _AlbumViewerState();
}

class _AlbumViewerState extends State<_AlbumViewer> {
  late final PageController _pc = PageController(initialPage: widget.initialIndex);
  late int _index = widget.initialIndex;

  @override
  void dispose() {
    _pc.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(
        backgroundColor: Colors.black,
        foregroundColor: Colors.white,
        title: Text('${_index + 1} / ${widget.images.length}',
            style: tgText(16, color: Colors.white, weight: FontWeight.w600)),
        actions: [
          // The viewer is where someone decides they want to keep a picture,
          // and it was the one place with no way to. Saving from here used to
          // mean backing out, long-pressing the bubble and hunting a menu.
          IconButton(
            tooltip: 'Save to device',
            icon: const Icon(Icons.download_rounded, color: Colors.white),
            onPressed: () {
              final att = widget.images[_index];
              saveAttachmentToDevice(
                context,
                fileId: att.id,
                url: widget.urlFor(att.id),
                name: att.name,
                sizeBytes: att.sizeBytes,
                kind: att.kind,
              );
            },
          ),
        ],
      ),
      body: PageView.builder(
        controller: _pc,
        itemCount: widget.images.length,
        onPageChanged: (i) => setState(() => _index = i),
        // SizedBox.expand, not Center. Center hands the image loose constraints,
        // so it lays out at its own pixel size and BoxFit.contain has nothing to
        // fit into — a modest photo opened as a small rectangle marooned in
        // black. Tight constraints make contain mean what it says: fill the
        // viewport on one axis, keep the aspect ratio on the other.
        itemBuilder: (_, i) => InteractiveViewer(
          minScale: 1,
          maxScale: 5,
          child: SizedBox.expand(
            child: CachedNetworkImage(
              imageUrl: widget.urlFor(widget.images[i].id),
              httpHeaders: widget.headers,
              fit: BoxFit.contain,
            ),
          ),
        ),
      ),
    );
  }
}
