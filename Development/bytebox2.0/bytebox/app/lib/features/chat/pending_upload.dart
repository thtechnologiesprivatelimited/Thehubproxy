// A media album being uploaded, shown optimistically in the chat/channel as an
// own message: local thumbnails with a per-file progress ring + a cancel ✕
// (Retry on failure), until the upload finishes and the real message replaces
// it. Reused by the chat thread and the channel view.
import 'dart:io';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:fc_native_video_thumbnail/fc_native_video_thumbnail.dart';
import 'package:flutter/material.dart';

import '../../core/models.dart' show formatBytes;
import '../backup/select/hash_worker.dart';
import 'tg_theme.dart';
import 'upload_service.dart';

class PendingUpload extends ChangeNotifier {
  final List<File> files;
  final String caption;
  final List<double> progress; // per-file, 0..1
  final List<int> sentBytes; // per-file bytes uploaded so far (for "X MB / Y MB")
  final List<int> totalBytes; // per-file total size

  /// Per-file cancel flag. Tapping ✕ on ONE attachment must drop only that one —
  /// cancelling one of five images used to abort the whole batch.
  final List<bool> cancelled;

  /// Per-file cancel token, so aborting one transfer leaves the others running.
  final List<CancelToken> tokens;

  bool failed = false;

  PendingUpload(this.files, this.caption)
      : progress = List<double>.filled(files.length, 0.0),
        sentBytes = List<int>.filled(files.length, 0),
        totalBytes = List<int>.filled(files.length, 0),
        cancelled = List<bool>.filled(files.length, false),
        tokens = List<CancelToken>.generate(files.length, (_) => CancelToken());

  /// Indices of the attachments still in play (not individually cancelled).
  List<int> get liveIndices => [for (var i = 0; i < files.length; i++) if (!cancelled[i]) i];

  /// True once every attachment has been cancelled — the card should disappear.
  bool get allCancelled => liveIndices.isEmpty;

  /// Records raw byte counts for the Telegram-style "X MB / Y MB" label. Call
  /// before [setProgress] (which is what actually fires the rebuild).
  void setBytes(int i, int sent, int total) {
    if (i < sentBytes.length) {
      sentBytes[i] = sent;
      totalBytes[i] = total;
    }
  }

  void setProgress(int i, double p) {
    if (i < progress.length) {
      progress[i] = p.clamp(0.0, 1.0);
      notifyListeners();
    }
  }

  void setFailed() {
    failed = true;
    notifyListeners();
  }

  void reset() {
    failed = false;
    for (var i = 0; i < progress.length; i++) {
      progress[i] = 0;
      sentBytes[i] = 0;
      totalBytes[i] = 0;
      // A cancelled attachment stays cancelled across a retry.
      if (!cancelled[i]) tokens[i] = CancelToken();
    }
    notifyListeners();
  }

  /// Cancels ONE attachment; the rest of the batch keeps uploading.
  void cancelFile(int i) {
    if (i < 0 || i >= cancelled.length || cancelled[i]) return;
    cancelled[i] = true;
    if (!tokens[i].isCancelled) tokens[i].cancel('cancelled');
    notifyListeners();
  }

  /// Cancels the whole batch.
  void cancel() {
    for (var i = 0; i < cancelled.length; i++) {
      cancelled[i] = true;
      if (!tokens[i].isCancelled) tokens[i].cancel('cancelled');
    }
    notifyListeners();
  }
}

/// Right-aligned optimistic album with progress overlays. [onCancelFile] drops a
/// SINGLE attachment (tapping ✕ on one of five images removes only that one);
/// [onCancel] aborts the whole batch; [onRetry] re-runs a failed upload.
class PendingAlbumCard extends StatelessWidget {
  final PendingUpload upload;
  final VoidCallback onCancel;
  final void Function(int index) onCancelFile;
  final VoidCallback onRetry;

  /// When the upload was sent "as a file" (Files-tab / send-as-document), every
  /// file — including videos — renders as a compact document card instead of the
  /// thumbnail mosaic, matching how the posted messages will look.
  final bool asFile;
  const PendingAlbumCard({
    super.key,
    required this.upload,
    required this.onCancel,
    required this.onCancelFile,
    required this.onRetry,
    this.asFile = false,
  });

  @override
  Widget build(BuildContext context) {
    final maxW = MediaQuery.of(context).size.width * 0.72;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 3, horizontal: 8),
      child: Align(
        alignment: Alignment.centerRight,
        child: AnimatedBuilder(
          animation: upload,
          builder: (context, _) {
            // Recomputed on every notify, so cancelling one attachment makes it
            // disappear and the mosaic re-flows around the survivors.
            final live = upload.liveIndices;
            if (live.isEmpty) return const SizedBox.shrink();
            // "As a file" → compact document cards; otherwise the thumbnail mosaic.
            if (asFile) return _compactList(maxW, live);
            final cols = live.length == 1 ? 1 : (live.length <= 4 ? 2 : 3);
            final side = ((maxW - (cols - 1) * 2) / cols).clamp(90.0, 220.0);
            return ClipRRect(
              borderRadius: BorderRadius.circular(14),
              child: ConstrainedBox(
                constraints: BoxConstraints(maxWidth: maxW),
                child: Wrap(
                  spacing: 2,
                  runSpacing: 2,
                  children: [for (final i in live) _tile(i, side.toDouble())],
                ),
              ),
            );
          },
        ),
      ),
    );
  }

  /// One compact document card per file (used for "as a file" sends), stacked
  /// vertically — thumbnail/icon + filename + size·EXT, with the progress ring &
  /// cancel ✕ over the thumbnail. Mirrors the posted file/video-file card so the
  /// message barely changes when the upload lands.
  Widget _compactList(double maxW, List<int> live) => Column(
        crossAxisAlignment: CrossAxisAlignment.end,
        mainAxisSize: MainAxisSize.min,
        children: [
          for (final i in live)
            Padding(
              padding: EdgeInsets.only(top: i == live.first ? 0 : 4),
              child: ConstrainedBox(
                constraints: BoxConstraints(maxWidth: maxW),
                child: _compactTile(i),
              ),
            ),
        ],
      );

  Widget _compactTile(int i) {
    final file = upload.files[i];
    final p = upload.progress[i];
    final name = file.path.split('/').last;
    final ext = name.contains('.') ? name.split('.').last.toUpperCase() : '';
    final size = upload.totalBytes[i];
    final isImage = _isImagePath(file.path);
    final isVideo = _isVideoPath(file.path);
    final subtitle = upload.failed
        ? 'Upload failed — tap to retry'
        : (size > 0
            ? [formatBytes(size), if (ext.isNotEmpty && ext.length <= 5) ext].join('  ·  ')
            : (ext.isNotEmpty && ext.length <= 5 ? ext : 'Uploading…'));
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 8),
      decoration: BoxDecoration(color: Tg.searchBg, borderRadius: BorderRadius.circular(12)),
      child: Row(mainAxisSize: MainAxisSize.min, children: [
        ClipRRect(
          borderRadius: BorderRadius.circular(10),
          child: SizedBox(
            width: 46,
            height: 46,
            child: Stack(fit: StackFit.expand, alignment: Alignment.center, children: [
              if (isImage)
                Image.file(file, fit: BoxFit.cover)
              else if (isVideo)
                _VideoThumb(file: file, side: 46)
              else
                Container(
                  color: const Color(0xFF1C2733),
                  alignment: Alignment.center,
                  child: Icon(Icons.insert_drive_file_rounded, color: Colors.white.withValues(alpha: 0.5), size: 22),
                ),
              Container(color: Colors.black.withValues(alpha: 0.35)),
              _overlay(p, i),
            ]),
          ),
        ),
        const SizedBox(width: 10),
        Flexible(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(name, maxLines: 2, overflow: TextOverflow.ellipsis, style: tgText(14.5, color: Tg.title, weight: FontWeight.w600, letterSpacing: 0)),
              const SizedBox(height: 3),
              Text(subtitle, style: tgText(12.5, color: Tg.subtitle, letterSpacing: 0)),
            ],
          ),
        ),
      ]),
    );
  }

  Widget _tile(int i, double side) {
    final p = upload.progress[i];
    final file = upload.files[i];
    // Images decode via Image.file; videos show their real first frame (extracted
    // natively, Telegram-style); documents/other files show a file card (icon +
    // name) — never a broken/black Image.file — all with the progress loader on
    // top and a live "X MB / Y MB" byte label.
    final isImage = _isImagePath(file.path);
    final isVideo = _isVideoPath(file.path);
    final sent = upload.sentBytes[i];
    final total = upload.totalBytes[i];
    final showBytes = !upload.failed && p < 1.0 && total > 0;
    return SizedBox(
      width: side,
      height: side,
      child: Stack(
        fit: StackFit.expand,
        children: [
          if (isImage)
            Image.file(file, fit: BoxFit.cover)
          else if (isVideo)
            _VideoThumb(file: file, side: side)
          else
            // Document / other file: Telegram-style card with an icon + filename.
            Container(
              color: const Color(0xFF1C2733),
              padding: const EdgeInsets.all(8),
              child: Column(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Icon(Icons.insert_drive_file_rounded, color: Colors.white.withValues(alpha: 0.35), size: side * 0.30),
                  const SizedBox(height: 6),
                  Text(
                    file.path.split('/').last,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    textAlign: TextAlign.center,
                    style: const TextStyle(color: Colors.white70, fontSize: 11),
                  ),
                ],
              ),
            ),
          Container(color: Colors.black.withValues(alpha: 0.35)),
          Center(child: _overlay(p, i)),
          // Telegram-style upload byte counter, top-left of the tile.
          if (showBytes)
            Positioned(
              left: 6,
              top: 6,
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                decoration: BoxDecoration(color: Colors.black.withValues(alpha: 0.55), borderRadius: BorderRadius.circular(8)),
                child: Text(
                  '${formatBytes(sent)} / ${formatBytes(total)}',
                  style: const TextStyle(color: Colors.white, fontSize: 11, fontWeight: FontWeight.w600),
                ),
              ),
            ),
        ],
      ),
    );
  }

  static bool _isVideoPath(String path) {
    const exts = {'mp4', 'mov', 'mkv', 'avi', 'webm', 'm4v', '3gp', 'flv', 'wmv', 'mpeg', 'mpg', 'ts'};
    final dot = path.lastIndexOf('.');
    if (dot < 0) return false;
    return exts.contains(path.substring(dot + 1).toLowerCase());
  }

  static bool _isImagePath(String path) {
    const exts = {'jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic', 'heif'};
    final dot = path.lastIndexOf('.');
    if (dot < 0) return false;
    return exts.contains(path.substring(dot + 1).toLowerCase());
  }

  /// Progress ring + ✕ for attachment [index]. The ✕ cancels ONLY that
  /// attachment — the rest of the batch keeps uploading.
  Widget _overlay(double p, int index) {
    if (upload.failed) {
      return GestureDetector(
        onTap: onRetry,
        behavior: HitTestBehavior.opaque,
        child: Container(
          width: 46,
          height: 46,
          alignment: Alignment.center,
          decoration: const BoxDecoration(color: Colors.black45, shape: BoxShape.circle),
          child: const Icon(Icons.refresh_rounded, color: Colors.white, size: 26),
        ),
      );
    }
    if (p >= 1.0) {
      return Container(
        width: 46,
        height: 46,
        alignment: Alignment.center,
        decoration: const BoxDecoration(color: Colors.black45, shape: BoxShape.circle),
        child: const Icon(Icons.check_rounded, color: Colors.white, size: 26),
      );
    }
    // Uploading: a ring showing progress with a cancel ✕ in the centre.
    return GestureDetector(
      onTap: () => onCancelFile(index),
      behavior: HitTestBehavior.opaque,
      child: SizedBox(
        width: 46,
        height: 46,
        child: Stack(
          alignment: Alignment.center,
          children: [
            Container(decoration: const BoxDecoration(color: Colors.black45, shape: BoxShape.circle)),
            SizedBox(
              width: 44,
              height: 44,
              child: CircularProgressIndicator(
                value: p == 0 ? null : p,
                strokeWidth: 2.5,
                color: Colors.white,
                backgroundColor: Colors.white24,
              ),
            ),
            const Icon(Icons.close_rounded, color: Colors.white, size: 20),
          ],
        ),
      ),
    );
  }
}

/// Memoised first-frame extraction, keyed by source path. The album card rebuilds
/// on every progress tick (and a file may reappear on retry/restore), so the
/// native extract must run at most once per video — the shared Future guarantees
/// it. Bounded by the number of in-flight upload files.
final Map<String, Future<Uint8List?>> _videoThumbCache = {};

Future<Uint8List?> _extractVideoThumb(String path) {
  return _videoThumbCache.putIfAbsent(path, () async {
    try {
      return await FcNativeVideoThumbnail().saveThumbnailToBytes(
        srcFile: path,
        width: 480,
        height: 480,
        format: 'jpeg',
        quality: 70,
      );
    } catch (_) {
      return null; // unsupported codec / unreadable → falls back to placeholder
    }
  });
}

/// The real first frame of an uploading video (Telegram-style), with a dark
/// videocam placeholder shown while it extracts or if extraction isn't possible.
class _VideoThumb extends StatefulWidget {
  final File file;
  final double side;
  const _VideoThumb({required this.file, required this.side});

  @override
  State<_VideoThumb> createState() => _VideoThumbState();
}

class _VideoThumbState extends State<_VideoThumb> {
  Uint8List? _bytes;

  @override
  void initState() {
    super.initState();
    _extractVideoThumb(widget.file.path).then((b) {
      if (mounted && b != null) setState(() => _bytes = b);
    });
  }

  @override
  Widget build(BuildContext context) {
    final b = _bytes;
    if (b != null) {
      return Image.memory(b, fit: BoxFit.cover, width: widget.side, height: widget.side, gaplessPlayback: true);
    }
    return Container(
      color: const Color(0xFF1C2733),
      alignment: Alignment.center,
      child: Icon(Icons.videocam_rounded, color: Colors.white.withValues(alpha: 0.35), size: widget.side * 0.34),
    );
  }
}

/// Whether a Dio failure is a transient network/server hiccup worth retrying
/// (timeouts, connection drops, 5xx) vs. a permanent error (auth, 4xx) or a
/// deliberate cancel.
bool _isTransientUpload(DioException e) {
  switch (e.type) {
    case DioExceptionType.connectionTimeout:
    case DioExceptionType.sendTimeout:
    case DioExceptionType.receiveTimeout:
    case DioExceptionType.connectionError:
      return true;
    case DioExceptionType.badResponse:
      return (e.response?.statusCode ?? 0) >= 500;
    default:
      return false;
  }
}

/// Runs one file's upload, retrying transient network failures a few times with
/// backoff so a brief connectivity blip doesn't fail the whole send. A cancel or
/// permanent error propagates immediately. Re-uploading already-received bytes is
/// cheap thanks to content-addressed dedup on the server.
Future<dynamic> _uploadWithRetry(CancelToken token, Future<dynamic> Function() attempt) async {
  const maxAttempts = 4;
  for (var n = 1;; n++) {
    try {
      return await attempt();
    } on DioException catch (e) {
      if (CancelToken.isCancel(e) || token.isCancelled) rethrow;
      if (n >= maxAttempts || !_isTransientUpload(e)) rethrow;
      await Future.delayed(Duration(seconds: n * 2)); // 2s, 4s, 6s backoff
      if (token.isCancelled) rethrow;
    }
  }
}

/// Shared upload runner: uploads each file (streaming progress into [pending]),
/// then calls [post] with the file ids. Returns true on success; on cancel it
/// resolves false; on failure it flags [pending] and returns false.
Future<bool> runPendingUpload(
  PendingUpload pending,
  dynamic api, // ApiClient
  Future<void> Function(List<String> fileIds, String caption) post,
) async {
  // Files up to this size go through the fast, reliable direct-upload endpoint
  // (streams through the box, no client pre-hash, no server re-verify). Only
  // genuinely large files use the presign → R2 path (needed above the box's
  // 256 MB direct cap; costs an up-front hash + a slower commit).
  const directMax = 240 * 1024 * 1024;
  final ids = <String>[];
  final n = pending.liveIndices.length;
  // Foreground notification so the upload survives the app being backgrounded.
  await UploadNotifier.begin(n == 1 ? 'Uploading a file…' : 'Uploading $n files…');
  try {
    var done = 0;
    for (var i = 0; i < pending.files.length; i++) {
      // Dropped by its own ✕ before we got to it — skip, keep the batch going.
      if (pending.cancelled[i]) continue;
      final f = pending.files[i];
      final token = pending.tokens[i];
      var lastPct = -1;
      void onProg(int sent, int total) {
        pending.setBytes(i, sent, total);
        pending.setProgress(i, total > 0 ? sent / total : 0);
        // Throttle notification updates to whole-percent changes.
        final pct = total > 0 ? (sent / total * 100).round() : 0;
        if (pct != lastPct) {
          lastPct = pct;
          UploadNotifier.progress(n == 1 ? 'Uploading…' : 'Uploading ${done + 1} of $n…', percent: pct);
        }
      }
      final size = await f.length();
      dynamic item;
      try {
        if (size <= directMax) {
          item = await _uploadWithRetry(token, () => api.uploadFile(file: f, onSendProgress: onProg, cancelToken: token));
        } else {
          // Large file: hash off the main isolate, presign, stream to R2. If
          // hashing fails, we can't presign — surface as a failure (a >240 MB file
          // can't go through the direct path anyway).
          String? sha;
          try {
            final hashes = await hashFilesInBackground([f.path]);
            sha = hashes.isNotEmpty ? hashes.first : null;
          } catch (_) {
            sha = null;
          }
          if (sha == null) {
            pending.setFailed();
            return false;
          }
          item = await _uploadWithRetry(token, () => api.uploadResumable(
                file: f,
                sha256: sha,
                size: size,
                name: f.path.split('/').last,
                onSendProgress: onProg,
                cancelToken: token,
              ));
        }
      } on DioException catch (e) {
        // THIS attachment was cancelled (its own ✕, or the whole batch) — drop it
        // and carry on with the rest instead of failing the entire send.
        if (CancelToken.isCancel(e) || pending.cancelled[i]) continue;
        rethrow;
      }
      ids.add(item.id as String);
      done++;
    }
    // Every attachment was cancelled — nothing to post; the manager drops the card.
    if (ids.isEmpty) return false;
    await post(ids, pending.caption);
    return true;
  } on DioException catch (e) {
    if (CancelToken.isCancel(e)) return false;
    pending.setFailed();
    return false;
  } catch (_) {
    pending.setFailed();
    return false;
  } finally {
    await UploadNotifier.end();
  }
}
