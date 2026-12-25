import 'package:cached_network_image/cached_network_image.dart';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:open_filex/open_filex.dart';
import 'package:path_provider/path_provider.dart';
import 'package:video_player/video_player.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../download/save_to_device.dart';
import '../files/archive_viewer_screen.dart';
import '../player/video_player_screen.dart';
import 'tg_theme.dart';

/// Opens a chat/channel attachment by its scoped URL (with auth headers) the
/// right way for its kind — image → fullscreen zoomable viewer (with a Save
/// button), video → an in-app player, documents/archives → an Open / Save sheet.
/// Mirrors Telegram's tap-to-open + download behaviour.
Future<void> openAttachment(
  BuildContext context, {
  required String url,
  required Map<String, String> headers,
  required Attachment att,
  ApiClient? api, // when provided, resolves media to a direct-R2 URL first
  // Keep-watching hand-off for channel videos: the player shows an Up-Next
  // card at the end and calls this to open the next one (through the ad gate).
  VoidCallback? onPlayNext,
  String? nextLabel,
}) async {
  if (att.isImage) {
    await Navigator.of(context).push(MaterialPageRoute(
      builder: (_) => _ImageViewer(url: url, headers: headers, att: att),
    ));
    return;
  }
  if (att.kind == FileKind.video) {
    // Stream straight from R2 when possible (skips proxying video through the
    // box — the main streaming-latency win). Falls back to the proxied URL.
    var playUrl = url;
    var playHeaders = headers;
    if (api != null) {
      final r = await api.resolveScopedMedia(url);
      playUrl = r.url;
      playHeaders = r.headers ?? const {};
    }
    if (!context.mounted) return;
    // Same feature-rich player used for files (gestures, speed, fit/fill,
    // lock, download) — file-only extras (quality/subtitles/share) auto-hide.
    await Navigator.of(context).push(MaterialPageRoute(
      // Play from wherever is fastest; download from the scoped URL. Handing
      // the presigned R2 URL to the downloader made it re-resolve and attach a
      // bearer, which R2 refuses with a 400 — every chat and channel video
      // download failed while playback looked perfect.
      builder: (_) => VideoPlayerScreen.url(
        url: playUrl,
        name: att.name,
        headers: playHeaders,
        downloadUrl: url,
        onPlayNext: onPlayNext,
        nextLabel: nextLabel,
      ),
    ));
    return;
  }
  _docSheet(context, url: url, headers: headers, att: att);
}

/// Documents / archives / apps: let the user Open (temp + OS default app) or
/// Save to device (into Download/ByteBox, tracked in the Transfer List).
void _docSheet(BuildContext context, {required String url, required Map<String, String> headers, required Attachment att}) {
  showModalBottomSheet(
    context: context,
    backgroundColor: Colors.white,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(16))),
    builder: (ctx) => SafeArea(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          const SizedBox(height: 8),
          ListTile(
            leading: Icon(Icons.open_in_new_rounded, color: Tg.accent),
            title: Text(att.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(15, weight: FontWeight.w600)),
            subtitle: Text('Open', style: tgText(13, color: Tg.subtitle)),
            onTap: () {
              Navigator.pop(ctx);
              _downloadAndOpen(context, url: url, headers: headers, att: att);
            },
          ),
          ListTile(
            leading: Icon(Icons.download_rounded, color: Tg.accent),
            title: Text('Save to device', style: tgText(15, weight: FontWeight.w600)),
            onTap: () {
              Navigator.pop(ctx);
              saveAttachmentToDevice(context, fileId: att.id, url: url, name: att.name, sizeBytes: att.sizeBytes, kind: att.kind);
            },
          ),
          const SizedBox(height: 6),
        ],
      ),
    ),
  );
}

/// Downloads [att] to a temp file (with auth) and opens it with the OS default
/// app — the path Telegram takes for documents / PDFs / archives.
Future<void> _downloadAndOpen(
  BuildContext context, {
  required String url,
  required Map<String, String> headers,
  required Attachment att,
}) async {
  final messenger = ScaffoldMessenger.of(context);
  final nav = Navigator.of(context);
  showDialog(
    context: context,
    barrierDismissible: false,
    builder: (_) => Center(child: CircularProgressIndicator(color: Tg.accent)),
  );
  var dialogOpen = true;
  void closeDialog() {
    if (dialogOpen) {
      dialogOpen = false;
      nav.pop();
    }
  }

  try {
    final dir = await getTemporaryDirectory();
    final safe = att.name.isEmpty ? 'file' : att.name.replaceAll(RegExp(r'[^\w.\- ]'), '_');
    final path = '${dir.path}/$safe';
    await Dio().download(url, path, options: Options(headers: headers));
    closeDialog();
    // Archives we can parse open in the in-app browser — many devices have no
    // zip handler at all, so OS handoff would dead-end at "No app can open".
    if (ArchiveViewerScreen.canBrowse(att.name)) {
      if (context.mounted) {
        await Navigator.of(context).push(MaterialPageRoute(
          builder: (_) => ArchiveViewerScreen(path: path, name: att.name),
        ));
      }
      return;
    }
    // Pass the MIME explicitly (same as the Files-tab open path): open_filex's
    // own extension map uses legacy types (.zip → application/x-zip-compressed)
    // that many device handlers don't register for.
    final mime = guessMime(att.name);
    final res = await OpenFilex.open(path, type: mime == 'application/octet-stream' ? null : mime);
    if (res.type != ResultType.done) {
      messenger.showSnackBar(SnackBar(content: Text('No app can open ${att.name}')));
    }
  } catch (_) {
    closeDialog();
    messenger.showSnackBar(const SnackBar(content: Text('Could not open file')));
  }
}

String _fmtDur(Duration d) {
  final h = d.inHours;
  final m = d.inMinutes.remainder(60).toString().padLeft(2, '0');
  final s = d.inSeconds.remainder(60).toString().padLeft(2, '0');
  return h > 0 ? '$h:$m:$s' : '$m:$s';
}

/// Fullscreen, pinch-zoomable image viewer.
class _ImageViewer extends StatelessWidget {
  final String url;
  final Map<String, String> headers;
  final Attachment att;
  const _ImageViewer({required this.url, required this.headers, required this.att});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(
        backgroundColor: Colors.black,
        foregroundColor: Colors.white,
        title: Text(att.name, style: tgText(16, color: Colors.white, weight: FontWeight.w600)),
        actions: [
          IconButton(
            tooltip: 'Save to device',
            icon: const Icon(Icons.download_rounded, color: Colors.white),
            onPressed: () => saveAttachmentToDevice(context, fileId: att.id, url: url, name: att.name, sizeBytes: att.sizeBytes, kind: att.kind),
          ),
        ],
      ),
      body: Center(
        child: InteractiveViewer(
          minScale: 1,
          maxScale: 5,
          child: CachedNetworkImage(
            imageUrl: url,
            httpHeaders: headers,
            fit: BoxFit.contain,
            placeholder: (_, _) => CircularProgressIndicator(color: Tg.accent),
            errorWidget: (_, _, _) => const Icon(Icons.broken_image_outlined, color: Colors.white54, size: 48),
          ),
        ),
      ),
    );
  }
}

/// In-app network video player (tap to toggle controls, scrub, play/pause).
class _VideoScreen extends StatefulWidget {
  final String url;
  final Map<String, String> headers;
  final String name;
  const _VideoScreen({required this.url, required this.headers, required this.name});

  @override
  State<_VideoScreen> createState() => _VideoScreenState();
}

class _VideoScreenState extends State<_VideoScreen> {
  VideoPlayerController? _c;
  bool _error = false;
  bool _controls = true;

  @override
  void initState() {
    super.initState();
    _init();
  }

  Future<void> _init() async {
    final c = VideoPlayerController.networkUrl(Uri.parse(widget.url), httpHeaders: widget.headers);
    try {
      await c.initialize();
      if (!mounted) {
        await c.dispose();
        return;
      }
      c.addListener(() {
        if (mounted) setState(() {});
      });
      await c.play();
      setState(() => _c = c);
    } catch (_) {
      await c.dispose();
      if (mounted) setState(() => _error = true);
    }
  }

  @override
  void dispose() {
    _c?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = _c;
    return Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(
        backgroundColor: Colors.black,
        foregroundColor: Colors.white,
        title: Text(widget.name, style: tgText(16, color: Colors.white, weight: FontWeight.w600)),
      ),
      body: Center(
        child: _error
            ? Text('Could not play video', style: tgText(15, color: Colors.white54))
            : c == null
                ? CircularProgressIndicator(color: Tg.accent)
                : GestureDetector(
                    onTap: () => setState(() => _controls = !_controls),
                    child: Stack(
                      alignment: Alignment.center,
                      children: [
                        AspectRatio(aspectRatio: c.value.aspectRatio, child: VideoPlayer(c)),
                        if (_controls) ...[
                          IconButton(
                            iconSize: 64,
                            icon: Icon(c.value.isPlaying ? Icons.pause_circle_filled : Icons.play_circle_filled, color: Colors.white),
                            onPressed: () => setState(() => c.value.isPlaying ? c.pause() : c.play()),
                          ),
                          Positioned(
                            left: 12,
                            right: 12,
                            bottom: 16,
                            child: Row(children: [
                              Text(_fmtDur(c.value.position), style: tgText(12, color: Colors.white)),
                              Expanded(
                                child: Padding(
                                  padding: const EdgeInsets.symmetric(horizontal: 8),
                                  child: VideoProgressIndicator(c, allowScrubbing: true, colors: VideoProgressColors(playedColor: Tg.accent)),
                                ),
                              ),
                              Text(_fmtDur(c.value.duration), style: tgText(12, color: Colors.white)),
                            ]),
                          ),
                        ],
                      ],
                    ),
                  ),
      ),
    );
  }
}
