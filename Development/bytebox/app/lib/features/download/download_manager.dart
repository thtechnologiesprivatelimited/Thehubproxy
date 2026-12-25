import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:open_filex/open_filex.dart';
import 'package:path_provider/path_provider.dart';

import '../../core/api_client.dart';
import 'media_store.dart';

/// Lifecycle of one managed download. Mirrors UploadItemState.
enum DownloadState { queued, downloading, paused, completed, failed, cancelled }

/// Where the bytes come from: an OWNED server file (by id, via the fast
/// direct-from-R2 path) or a scoped attachment URL (chat/channel). Fresh auth is
/// applied on every attempt, so a paused/retried download after a token refresh
/// or app restart never fails on a stale token.
enum DownloadScope { owned, url }

/// A single managed download, owned by [DownloadManager] so its state survives
/// the screen closing (and an app restart, via persistence).
class DownloadItem {
  final String id;
  final String name;
  final int sizeBytes;
  final double progress; // 0..1
  final DownloadState state;
  final String? error;
  final int createdAtMs;
  final double speedBps; // transient live speed
  // Source.
  final String fileId; // owned file id, or the attachment's file id (for dedup)
  final DownloadScope scope;
  final String? url; // scoped attachment URL for the `url` scope
  final String kind; // image|video|audio|other → picks the public collection
  final String mime;
  // Set once complete: the public location label (e.g. "Download/ByteBox/x.pdf")
  // and the openable URI (a content:// URI on API 29+, a file path on legacy).
  final String? savedPath;
  final String? savedUri;

  const DownloadItem({
    required this.id,
    required this.name,
    this.sizeBytes = 0,
    this.progress = 0,
    this.state = DownloadState.queued,
    this.error,
    required this.createdAtMs,
    this.speedBps = 0,
    required this.fileId,
    this.scope = DownloadScope.owned,
    this.url,
    this.kind = 'other',
    this.mime = 'application/octet-stream',
    this.savedPath,
    this.savedUri,
  });

  int get receivedBytes => (sizeBytes * progress).round();
  bool get isActive => state == DownloadState.queued || state == DownloadState.downloading;
  bool get isPaused => state == DownloadState.paused;
  bool get isFailed => state == DownloadState.failed;
  bool get isCompleted => state == DownloadState.completed;
  bool get isCancelled => state == DownloadState.cancelled;
  bool get isFinished => isCompleted || isCancelled;

  /// Estimated seconds remaining (null when unknown), from live speed.
  int? get etaSeconds {
    if (state != DownloadState.downloading || speedBps <= 0 || sizeBytes <= 0) return null;
    final remaining = sizeBytes - receivedBytes;
    if (remaining <= 0) return 0;
    return (remaining / speedBps).round();
  }

  DownloadItem copyWith({
    double? progress,
    DownloadState? state,
    String? error,
    bool clearError = false,
    double? speedBps,
    String? savedPath,
    String? savedUri,
  }) =>
      DownloadItem(
        id: id,
        name: name,
        sizeBytes: sizeBytes,
        progress: progress ?? this.progress,
        state: state ?? this.state,
        error: clearError ? null : (error ?? this.error),
        createdAtMs: createdAtMs,
        speedBps: speedBps ?? this.speedBps,
        fileId: fileId,
        scope: scope,
        url: url,
        kind: kind,
        mime: mime,
        savedPath: savedPath ?? this.savedPath,
        savedUri: savedUri ?? this.savedUri,
      );

  Map<String, dynamic> toJson() => {
        'id': id,
        'name': name,
        'sizeBytes': sizeBytes,
        'state': state.name,
        'createdAtMs': createdAtMs,
        'error': error,
        'fileId': fileId,
        'scope': scope.name,
        'url': url,
        'kind': kind,
        'mime': mime,
        'savedPath': savedPath,
        'savedUri': savedUri,
      };

  factory DownloadItem.fromJson(Map<String, dynamic> j) => DownloadItem(
        id: j['id'] as String,
        name: (j['name'] as String?) ?? 'file',
        sizeBytes: (j['sizeBytes'] as num?)?.toInt() ?? 0,
        state: DownloadState.values.firstWhere((s) => s.name == j['state'], orElse: () => DownloadState.queued),
        createdAtMs: (j['createdAtMs'] as num?)?.toInt() ?? 0,
        error: j['error'] as String?,
        fileId: (j['fileId'] as String?) ?? '',
        scope: DownloadScope.values.firstWhere((s) => s.name == j['scope'], orElse: () => DownloadScope.owned),
        url: j['url'] as String?,
        kind: (j['kind'] as String?) ?? 'other',
        mime: (j['mime'] as String?) ?? 'application/octet-stream',
        savedPath: j['savedPath'] as String?,
        savedUri: j['savedUri'] as String?,
      );
}

/// A request to download one file into device storage.
class DownloadRequest {
  final String name;
  final int sizeBytes;
  final String fileId;
  final DownloadScope scope;
  final String? url; // for the `url` scope (chat/channel attachment)
  final String kind;
  final String mime;
  const DownloadRequest({
    required this.name,
    required this.fileId,
    this.sizeBytes = 0,
    this.scope = DownloadScope.owned,
    this.url,
    this.kind = 'other',
    this.mime = 'application/octet-stream',
  });
}

class DownloadManagerState {
  final List<DownloadItem> items;
  const DownloadManagerState({this.items = const []});

  List<DownloadItem> get active => items.where((i) => i.isActive).toList();
  bool get hasActive => active.isNotEmpty;
  bool get hasFinished => items.any((i) => i.isFinished || i.isFailed);

  DownloadManagerState copyWith({List<DownloadItem>? items}) => DownloadManagerState(items: items ?? this.items);
}

/// App-wide download engine — the download counterpart of [UploadManager]. Owns
/// the queue, runs transfers independently of any screen (bounded to
/// [_maxConcurrent] at once), supports per-item pause/resume/cancel/retry, and
/// persists a snapshot so history + queue survive an app restart. On completion a
/// file is published to PUBLIC storage via [MediaStoreSaver] (visible in file
/// managers / Gallery).
class DownloadManager extends Notifier<DownloadManagerState> {
  ApiClient get _api => ref.read(apiClientProvider);
  FlutterSecureStorage get _store => ref.read(secureStorageProvider);

  final Map<String, CancelToken> _tokens = {};
  final Set<String> _inFlight = {};
  bool _filling = false;

  // Bumped 3→6: with direct-from-R2 resolution most transfers no longer proxy
  // through the single API box, so more parallel sockets pay off on WiFi/5G.
  static const _maxConcurrent = 6;
  static const _kQueue = 'download.queue';
  static const _historyCap = 200;

  @override
  DownloadManagerState build() {
    _load();
    return const DownloadManagerState();
  }

  Future<void> _load() async {
    String? raw;
    try {
      raw = await _store.read(key: _kQueue);
    } catch (_) {
      // Secure storage THROWS rather than returning null when an entry can no
      // longer be decrypted, and Android rotates the KeyStore key on reinstall.
      // build() does not await this, so the exception surfaced nowhere and the
      // transfer list simply came up empty — every launch, permanently, because
      // the unreadable value stayed put and failed again next time. Dropping it
      // lets the next save start a history that survives.
      try {
        await _store.delete(key: _kQueue);
      } catch (_) {/* nothing more to try */}
      return;
    }
    if (raw == null) return;
    try {
      final list = (jsonDecode(raw) as List)
          .map((e) => DownloadItem.fromJson((e as Map).cast<String, dynamic>()))
          .toList();
      // A transfer the app interrupted picks itself back up; one the USER
      // paused stays paused. The saved state already tells them apart —
      // queued/downloading means it was still going when the app went away,
      // while paused is a deliberate choice — so restoring everything as paused
      // threw that distinction away and made the reader press play on a
      // download they never stopped.
      //
      // Progress resets because there is no range-resume: the retry starts the
      // file again, and showing a part-full bar that is about to restart would
      // be a lie about what happens next.
      final restored = list
          .map((i) => i.isActive ? i.copyWith(state: DownloadState.queued, progress: 0) : i)
          .toList();
      state = DownloadManagerState(items: restored);
      if (restored.any((i) => i.isActive)) _run();
    } catch (_) {/* corrupt snapshot → start clean */}
  }

  Future<void> _persist() async {
    final keep = state.items.length > _historyCap ? state.items.sublist(state.items.length - _historyCap) : state.items;
    try {
      await _store.write(key: _kQueue, value: jsonEncode(keep.map((i) => i.toJson()).toList()));
    } catch (_) {/* best effort */}
  }

  void _set(List<DownloadItem> items) => state = state.copyWith(items: items);

  DownloadItem? _byId(String id) {
    for (final i in state.items) {
      if (i.id == id) return i;
    }
    return null;
  }

  List<DownloadItem> _replace(String id, DownloadItem Function(DownloadItem) f) =>
      state.items.map((i) => i.id == id ? f(i) : i).toList();

  /// Adds requests to the queue and kicks the runner. De-dups by fileId against
  /// any item that is active or already completed (prevents duplicate downloads).
  Future<void> enqueue(List<DownloadRequest> reqs) async {
    if (reqs.isEmpty) return;
    final now = DateTime.now().millisecondsSinceEpoch;
    // Only an IN-FLIGHT transfer blocks a new one. A COMPLETED one used to
    // block it too, so asking for a file you had already saved did nothing at
    // all: no row, no progress, no message — while the snackbar still said it
    // had been added. Asking again is asking again; people re-download things
    // they have deleted from their phone.
    final inFlight = {
      for (final i in state.items)
        if (i.isActive) i.fileId,
    };
    final added = <DownloadItem>[];
    final requeued = <String>{};
    var k = 0;
    for (final r in reqs) {
      if (inFlight.contains(r.fileId)) continue;
      requeued.add(r.fileId);
      added.add(DownloadItem(
        id: '$now-${k++}-${r.fileId.hashCode}',
        name: r.name,
        sizeBytes: r.sizeBytes,
        fileId: r.fileId,
        scope: r.scope,
        url: r.url,
        kind: r.kind,
        mime: r.mime,
        createdAtMs: now + k,
      ));
    }
    if (added.isEmpty) return;
    // Drop the finished row for anything being asked for again, so the list
    // shows one entry per file rather than a pile of identical history.
    final kept = state.items.where((i) => !(requeued.contains(i.fileId) && !i.isActive)).toList();
    _set([...kept, ...added]);
    await _persist();
    _run();
  }

  DownloadItem? _firstQueuedFree() {
    for (final i in state.items) {
      if (i.state == DownloadState.queued && !_inFlight.contains(i.id)) return i;
    }
    return null;
  }

  Future<void> _run() async {
    if (_filling) return;
    _filling = true;
    try {
      while (_inFlight.length < _maxConcurrent) {
        final next = _firstQueuedFree();
        if (next == null) break;
        _inFlight.add(next.id);
        unawaited(_downloadOne(next).whenComplete(() {
          _inFlight.remove(next.id);
          _run();
        }));
      }
    } finally {
      _filling = false;
    }
  }

  Future<void> _downloadOne(DownloadItem item) async {
    final token = CancelToken();
    _tokens[item.id] = token;
    _set(_replace(item.id, (i) => i.copyWith(state: DownloadState.downloading, progress: 0, clearError: true)));

    String? tmpPath;
    try {
      final dir = await getTemporaryDirectory();
      tmpPath = '${dir.path}/dl-${item.id}.part';
      var lastRx = 0;
      var lastMs = DateTime.now().millisecondsSinceEpoch;
      void onProg(int rx, int total) {
        if (total <= 0) return;
        final p = (rx / total).clamp(0.0, 1.0);
        final cur = _byId(item.id)?.progress ?? 0;
        // Whole-percent throttle so a big file doesn't fire hundreds of rebuilds.
        if ((p * 100).floor() != (cur * 100).floor()) {
          final now = DateTime.now().millisecondsSinceEpoch;
          final dt = (now - lastMs) / 1000.0;
          final speed = dt > 0 ? (rx - lastRx) / dt : 0.0;
          lastRx = rx;
          lastMs = now;
          _set(_replace(item.id, (i) => i.copyWith(progress: p, speedBps: speed > 0 ? speed : i.speedBps)));
        }
      }

      // Rebuild the request with fresh auth every attempt.
      switch (item.scope) {
        case DownloadScope.owned:
          await _api.downloadToFile(item.fileId, tmpPath, onReceiveProgress: onProg, cancelToken: token);
        case DownloadScope.url:
          // Resolve to a direct-from-R2 URL when possible so the bytes don't
          // proxy through the box.
          final resolved = await _api.resolveScopedMedia(item.url!);
          try {
            await _api.downloadUrlToFile(resolved.url, tmpPath,
                headers: resolved.headers, onReceiveProgress: onProg, cancelToken: token);
          } on DioException catch (e) {
            // The comment above used to claim a fallback that only existed on
            // the OWNED path — this branch failed outright. When the media host
            // is unreachable (a missing DNS record took it out entirely once)
            // every chat and channel download died while the API itself was
            // healthy, because those bytes never touch the API.
            //
            // The proxied route still works in that case, so try it. Cancels
            // are not failures, and if the resolver already handed back the
            // proxied URL there is nothing left to fall back to.
            if (CancelToken.isCancel(e) || resolved.url == item.url) rethrow;
            await _api.downloadUrlToFile(item.url!, tmpPath,
                headers: await _api.authHeaders(), onReceiveProgress: onProg, cancelToken: token);
          }
      }

      // Publish the finished file into public, file-manager-visible storage.
      final saved = await MediaStoreSaver.saveToDownloads(srcPath: tmpPath, name: item.name, mime: item.mime, kind: item.kind);
      if (saved == null) throw Exception('save_failed');
      _set(_replace(item.id, (i) => i.copyWith(state: DownloadState.completed, progress: 1, speedBps: 0, savedPath: saved.label, savedUri: saved.uri)));
    } on DioException catch (e) {
      if (!CancelToken.isCancel(e)) {
        _set(_replace(item.id, (i) => i.copyWith(state: DownloadState.failed, error: _reason(e))));
      }
    } catch (e) {
      _set(_replace(item.id, (i) => i.copyWith(
            state: DownloadState.failed,
            error: '$e'.contains('save_failed')
                ? 'Downloaded, but the file could not be saved to your device.'
                : 'Could not save the file to your device.',
          )));
    } finally {
      _tokens.remove(item.id);
      if (tmpPath != null) {
        try {
          await File(tmpPath).delete();
        } catch (_) {/* best effort */}
      }
      await _persist();
    }
  }

  void pause(String id) {
    final item = _byId(id);
    if (item == null || item.isFinished) return;
    _set(_replace(id, (i) => i.copyWith(state: DownloadState.paused, progress: 0, speedBps: 0)));
    _tokens[id]?.cancel('paused');
    _persist();
  }

  void resume(String id) {
    final item = _byId(id);
    if (item == null || !item.isPaused) return;
    _set(_replace(id, (i) => i.copyWith(state: DownloadState.queued, clearError: true)));
    _persist();
    _run();
  }

  void cancel(String id) {
    final item = _byId(id);
    if (item == null || item.isFinished) return;
    _set(_replace(id, (i) => i.copyWith(state: DownloadState.cancelled, progress: 0, speedBps: 0)));
    _tokens[id]?.cancel('cancelled');
    _persist();
  }

  void retry(String id) {
    final item = _byId(id);
    if (item == null || !(item.isFailed || item.isCancelled)) return;
    _set(_replace(id, (i) => i.copyWith(state: DownloadState.queued, progress: 0, clearError: true)));
    _persist();
    _run();
  }

  /// Why a transfer failed, in words the reader can act on.
  ///
  /// Every failure used to read "Download failed.", which is the same sentence
  /// for no signal, a stalled connection, an expired session and a server
  /// fault — and only one of those is worth retrying immediately. It also cost
  /// real time to diagnose: a report of "downloads are failing" carried no
  /// information at all.
  static String _reason(DioException e) {
    switch (e.type) {
      case DioExceptionType.connectionError:
      case DioExceptionType.connectionTimeout:
        return 'Could not reach the server. Check your connection and retry.';
      case DioExceptionType.receiveTimeout:
      case DioExceptionType.sendTimeout:
        return 'The transfer stalled. Retry to resume.';
      case DioExceptionType.badCertificate:
        return 'The server certificate was rejected.';
      case DioExceptionType.badResponse:
        final code = e.response?.statusCode;
        if (code == 401 || code == 403) return 'Your session expired. Sign in and retry.';
        if (code == 404) return 'This file is no longer available.';
        return 'The server refused the download${code == null ? '' : ' ($code)'}.';
      case DioExceptionType.cancel:
      case DioExceptionType.unknown:
        // unknown wraps SocketException, which is what a dead host looks like.
        final msg = e.error?.toString() ?? '';
        if (msg.contains('SocketException') || msg.contains('Failed host lookup')) {
          return 'Could not reach the media server.';
        }
        return apiErrorMessage(e, fallback: 'Download failed.');
    }
  }

  /// Retries every failed item. Skips completed + cancelled.
  void retryAllFailed() {
    _set(state.items
        .map((i) => i.isFailed ? i.copyWith(state: DownloadState.queued, progress: 0, clearError: true) : i)
        .toList());
    _persist();
    _run();
  }

  void resumeAllPaused() {
    _set(state.items.map((i) => i.isPaused ? i.copyWith(state: DownloadState.queued, clearError: true) : i).toList());
    _persist();
    _run();
  }

  void pauseAll() {
    for (final i in state.items) {
      if (i.isActive) _tokens[i.id]?.cancel('paused');
    }
    _set(state.items.map((i) => i.isActive ? i.copyWith(state: DownloadState.paused, progress: 0, speedBps: 0) : i).toList());
    _persist();
  }

  void remove(String id) {
    final item = _byId(id);
    if (item == null) return;
    if (item.isActive) _tokens[id]?.cancel('removed');
    _set(state.items.where((i) => i.id != id).toList());
    _persist();
  }

  /// Clears completed + failed + cancelled entries, leaving active + paused
  /// transfers untouched (the caller confirms if any are active).
  void clearAll() {
    _set(state.items.where((i) => i.isActive || i.isPaused).toList());
    _persist();
  }
}

final downloadManagerProvider =
    NotifierProvider<DownloadManager, DownloadManagerState>(DownloadManager.new);

/// Opens a completed download with the right app (APK → package installer).
/// Returns a user-facing error string if it couldn't, or null on success.
Future<String?> openDownloadedItem(DownloadItem item) async {
  final uri = item.savedUri;
  if (uri == null) return 'This download is no longer available.';
  if (uri.startsWith('content://')) {
    final ok = await MediaStoreSaver.openDownloaded(uri, item.mime);
    return ok ? null : 'No app on your device can open this file.';
  }
  // Legacy absolute file path → open_filex (bundles its own FileProvider).
  if (!await File(uri).exists()) return 'File not found — it may have been moved or deleted.';
  final res = await OpenFilex.open(uri, type: item.mime == 'application/octet-stream' ? null : item.mime);
  return res.type == ResultType.done ? null : 'No app on your device can open this file.';
}
