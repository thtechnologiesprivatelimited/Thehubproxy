import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:path_provider/path_provider.dart';
import 'package:saf_stream/saf_stream.dart';

import '../../ads/ads_manager.dart';
import '../../core/api_client.dart';
import '../../core/session.dart';
import '../backup/select/hash_worker.dart';
import '../files/files_providers.dart';
import 'upload_prefs.dart';

/// The lifecycle of one managed upload.
///
/// Note on pause/resume: ByteBox's API has no resumable (tus) upload yet, so a
/// paused transfer is cancelled and the file restarts from the beginning on
/// resume. Files already on the server return instantly via content dedup, so
/// re-running a finished item is cheap; only a half-sent file repeats.
enum UploadItemState { pending, uploading, paused, completed, failed, cancelled }

/// A single upload, owned by [UploadManager] (not by any screen) so its state
/// survives the upload sheet being closed. Backed by a local [filePath] or an
/// Android SAF [safUri] (copied to a temp file at upload time).
class UploadItem {
  final String id;
  final String name;
  final String? filePath;
  final String? safUri;
  final String? folderId;
  final int sizeBytes;
  final double progress; // 0..1
  final UploadItemState state;
  final String? error;
  final int createdAtMs;
  final double speedBps; // transient live transfer speed, bytes/sec
  final String? fileId; // server file id once the upload completes (tap to open)

  const UploadItem({
    required this.id,
    required this.name,
    this.filePath,
    this.safUri,
    this.folderId,
    this.sizeBytes = 0,
    this.progress = 0,
    this.state = UploadItemState.pending,
    this.error,
    required this.createdAtMs,
    this.speedBps = 0,
    this.fileId,
  });

  /// Bytes already sent (derived from progress).
  int get sentBytes => (sizeBytes * progress).round();

  bool get isActive => state == UploadItemState.pending || state == UploadItemState.uploading;
  bool get isPaused => state == UploadItemState.paused;
  bool get isFailed => state == UploadItemState.failed;
  bool get isCompleted => state == UploadItemState.completed;
  bool get isCancelled => state == UploadItemState.cancelled;
  bool get isFinished => isCompleted || isCancelled;

  /// Can this item still be uploaded from its source? (Completed/cancelled can't;
  /// a SAF item or an existing local file can.)
  bool get hasSource => safUri != null || (filePath != null && File(filePath!).existsSync());

  UploadItem copyWith({
    double? progress,
    UploadItemState? state,
    String? error,
    bool clearError = false,
    double? speedBps,
    String? fileId,
  }) {
    return UploadItem(
      id: id,
      name: name,
      filePath: filePath,
      safUri: safUri,
      folderId: folderId,
      sizeBytes: sizeBytes,
      progress: progress ?? this.progress,
      state: state ?? this.state,
      error: clearError ? null : (error ?? this.error),
      createdAtMs: createdAtMs,
      speedBps: speedBps ?? this.speedBps,
      fileId: fileId ?? this.fileId,
    );
  }

  Map<String, dynamic> toJson() => {
        'id': id,
        'name': name,
        'filePath': filePath,
        'safUri': safUri,
        'folderId': folderId,
        'sizeBytes': sizeBytes,
        'state': state.name,
        'createdAtMs': createdAtMs,
        'error': error,
        'fileId': fileId,
      };

  factory UploadItem.fromJson(Map<String, dynamic> j) => UploadItem(
        id: j['id'] as String,
        name: (j['name'] as String?) ?? 'file',
        filePath: j['filePath'] as String?,
        safUri: j['safUri'] as String?,
        folderId: j['folderId'] as String?,
        sizeBytes: (j['sizeBytes'] as num?)?.toInt() ?? 0,
        state: UploadItemState.values.firstWhere(
          (s) => s.name == j['state'],
          orElse: () => UploadItemState.pending,
        ),
        createdAtMs: (j['createdAtMs'] as num?)?.toInt() ?? 0,
        error: j['error'] as String?,
        fileId: j['fileId'] as String?,
      );
}

/// A request to upload one file, produced by the upload sheet's pickers and
/// handed to [UploadManager.enqueue].
class UploadRequest {
  final String name;
  final String? filePath;
  final String? safUri;
  final String? folderId;
  final int sizeBytes;
  const UploadRequest({required this.name, this.filePath, this.safUri, this.folderId, this.sizeBytes = 0});
}

class UploadManagerState {
  final List<UploadItem> items;
  const UploadManagerState({this.items = const []});

  List<UploadItem> get active => items.where((i) => i.isActive).toList();
  List<UploadItem> get paused => items.where((i) => i.isPaused).toList();
  List<UploadItem> get failed => items.where((i) => i.isFailed).toList();
  List<UploadItem> get completed => items.where((i) => i.isCompleted).toList();
  List<UploadItem> get cancelled => items.where((i) => i.isCancelled).toList();

  int get activeCount => active.length;
  bool get hasActive => active.isNotEmpty;
  bool get hasFinished => items.any((i) => i.isFinished);

  /// Mean progress across the in-flight batch (active + just-completed), for the
  /// global indicator. 0 when nothing is active.
  double get batchProgress {
    final batch = items.where((i) => i.isActive || i.isCompleted).toList();
    if (batch.isEmpty) return 0;
    final sum = batch.fold<double>(0, (s, i) => s + (i.isCompleted ? 1.0 : i.progress));
    return (sum / batch.length).clamp(0.0, 1.0);
  }

  UploadManagerState copyWith({List<UploadItem>? items}) => UploadManagerState(items: items ?? this.items);
}

/// App-wide upload engine. Owns the queue, runs transfers independent of any
/// screen, supports per-item pause/resume/retry/cancel, and persists a snapshot
/// so the queue and history survive the sheet closing (and an app restart).
class UploadManager extends Notifier<UploadManagerState> {
  ApiClient get _api => ref.read(apiClientProvider);
  FlutterSecureStorage get _store => ref.read(secureStorageProvider);

  final Map<String, CancelToken> _tokens = {};
  // Ids currently being uploaded. Bounds parallelism and prevents the same item
  // being picked twice when several _run() calls overlap.
  final Set<String> _inFlight = {};
  bool _filling = false;

  // How many uploads run at once. Bumped 3→6: presigned uploads stream straight
  // to R2 (not through the API box), so more parallel transfers help on WiFi/5G
  // while staying modest enough that mobile radios don't thrash.
  static const _maxConcurrent = 6;

  static const _kQueue = 'upload.queue';
  static const _historyCap = 200;

  @override
  UploadManagerState build() {
    _load();
    return const UploadManagerState();
  }

  Future<void> _load() async {
    final raw = await _store.read(key: _kQueue);
    if (raw == null) return;
    try {
      final list = (jsonDecode(raw) as List)
          .map((e) => UploadItem.fromJson((e as Map).cast<String, dynamic>()))
          .toList();
      // Nothing should upload silently on launch (data cost, no background
      // engine) — anything that was in-flight or queued comes back paused so the
      // user resumes it deliberately. Completed/failed/cancelled stay as history.
      final restored = list
          .map((i) => i.isActive ? i.copyWith(state: UploadItemState.paused, progress: 0) : i)
          .toList();
      state = UploadManagerState(items: restored);
    } catch (_) {
      // Corrupt snapshot — start clean rather than crash.
    }
  }

  Future<void> _persist() async {
    final keep = state.items.length > _historyCap ? state.items.sublist(state.items.length - _historyCap) : state.items;
    try {
      await _store.write(key: _kQueue, value: jsonEncode(keep.map((i) => i.toJson()).toList()));
    } catch (_) {/* best effort */}
  }

  void _set(List<UploadItem> items) => state = state.copyWith(items: items);

  UploadItem? _byId(String id) {
    for (final i in state.items) {
      if (i.id == id) return i;
    }
    return null;
  }

  List<UploadItem> _replace(String id, UploadItem Function(UploadItem) f) =>
      state.items.map((i) => i.id == id ? f(i) : i).toList();

  /// Adds requests to the queue (chronological order) and kicks the runner.
  Future<void> enqueue(List<UploadRequest> reqs) async {
    if (reqs.isEmpty) return;
    final now = DateTime.now().millisecondsSinceEpoch;
    final added = <UploadItem>[
      for (var k = 0; k < reqs.length; k++)
        UploadItem(
          id: '$now-$k-${reqs[k].name.hashCode}',
          name: reqs[k].name,
          filePath: reqs[k].filePath,
          safUri: reqs[k].safUri,
          folderId: reqs[k].folderId,
          sizeBytes: reqs[k].sizeBytes,
          createdAtMs: now + k,
        ),
    ];
    _set([...state.items, ...added]);
    await _persist();
    _run();
  }

  UploadItem? _firstPendingFree() {
    for (final i in state.items) {
      if (i.state == UploadItemState.pending && !_inFlight.contains(i.id)) return i;
    }
    return null;
  }

  /// Fills up to [_maxConcurrent] worker slots with pending items and lets them
  /// run in parallel. Re-entrant-safe: the `_filling` guard serialises the
  /// (async) network check, and slots are reserved synchronously in `_inFlight`
  /// so overlapping calls never double-pick an item. Each finished upload calls
  /// `_run()` again to pull the next pending item.
  Future<void> _run() async {
    if (_filling) return;
    _filling = true;
    try {
      // Network gate (global preference) — checked once per fill, only if there
      // is actually something waiting to start.
      if (_firstPendingFree() != null && _inFlight.length < _maxConcurrent) {
        final prefs = await ref.read(uploadPrefsProvider.notifier).current();
        final net = await currentNetwork();
        if (!networkAllows(prefs.network, net)) {
          _set(state.items
              .map((i) => i.state == UploadItemState.pending
                  ? i.copyWith(state: UploadItemState.paused, error: networkBlockedMessage(prefs.network, net))
                  : i)
              .toList());
          await _persist();
          return;
        }
      }
      while (_inFlight.length < _maxConcurrent) {
        final next = _firstPendingFree();
        if (next == null) break;
        _inFlight.add(next.id); // reserve the slot synchronously
        unawaited(_uploadOne(next).whenComplete(() {
          _inFlight.remove(next.id);
          // Batch drained (nothing in flight, nothing pending) → full-screen ad
          // at this natural break. Global min-gap keeps it from firing too often.
          if (_inFlight.isEmpty && _firstPendingFree() == null) {
            AdsManager.instance.maybeShowInterstitial(placement: 'upload_complete');
          }
          _run(); // pull the next pending item into the freed slot
        }));
      }
    } finally {
      _filling = false;
    }
  }

  Future<void> _uploadOne(UploadItem item) async {
    final token = CancelToken();
    _tokens[item.id] = token;
    _set(_replace(item.id, (i) => i.copyWith(state: UploadItemState.uploading, progress: 0, clearError: true)));

    String? tempPath;
    try {
      final File file;
      if (item.safUri != null) {
        final dir = await getTemporaryDirectory();
        tempPath = '${dir.path}/up-${item.id}';
        await SafStream().copyToLocalFile(item.safUri!, tempPath);
        file = File(tempPath);
      } else {
        file = File(item.filePath!);
      }
      var lastSent = 0;
      var lastMs = DateTime.now().millisecondsSinceEpoch;
      void onProg(int sent, int total) {
        if (total <= 0) return;
        final p = (sent / total).clamp(0.0, 1.0);
        final cur = _byId(item.id)?.progress ?? 0;
        // Whole-percent throttle so a big file doesn't fire hundreds of rebuilds.
        if ((p * 100).floor() != (cur * 100).floor()) {
          final now = DateTime.now().millisecondsSinceEpoch;
          final dt = (now - lastMs) / 1000.0;
          final speed = dt > 0 ? (sent - lastSent) / dt : 0.0;
          lastSent = sent;
          lastMs = now;
          _set(_replace(item.id, (i) => i.copyWith(progress: p, speedBps: speed > 0 ? speed : i.speedBps)));
        }
      }

      // Hash off-thread so we can use the direct-to-R2 path (bytes bypass the box,
      // instant re-link on dedup). If hashing fails, fall back to multipart.
      final size = await file.length();
      String? sha;
      try {
        final hs = await hashFilesInBackground([file.path]);
        sha = hs.isNotEmpty ? hs.first : null;
      } catch (_) {
        sha = null;
      }
      final uploaded = sha != null
          ? await _api.uploadResumable(
              file: file,
              sha256: sha,
              size: size,
              name: item.name,
              folderId: item.folderId,
              cancelToken: token,
              onSendProgress: onProg,
            )
          : await _api.uploadFile(
              file: file,
              name: item.name,
              folderId: item.folderId,
              cancelToken: token,
              onSendProgress: onProg,
            );
      _set(_replace(item.id, (i) => i.copyWith(state: UploadItemState.completed, progress: 1, speedBps: 0, fileId: uploaded.id)));
      ref.invalidate(rootListingProvider);
      try {
        await ref.read(sessionProvider.notifier).refreshUser();
      } catch (_) {/* best effort */}
    } on DioException catch (e) {
      // A cancel is a deliberate pause/cancel — leave the state set by those methods.
      if (!CancelToken.isCancel(e)) {
        _set(_replace(item.id, (i) => i.copyWith(state: UploadItemState.failed, error: apiErrorMessage(e))));
      }
    } catch (e) {
      _set(_replace(item.id, (i) => i.copyWith(state: UploadItemState.failed, error: apiErrorMessage(e))));
    } finally {
      _tokens.remove(item.id);
      if (tempPath != null) {
        try {
          await File(tempPath).delete();
        } catch (_) {/* best effort */}
      }
      await _persist();
    }
  }

  /// Pause an item: cancels an in-flight transfer (no byte-resume support) and
  /// marks it paused so it can be resumed later.
  void pause(String id) {
    final item = _byId(id);
    if (item == null || item.isFinished) return;
    _set(_replace(id, (i) => i.copyWith(state: UploadItemState.paused, progress: 0)));
    _tokens[id]?.cancel('paused');
    _persist();
  }

  /// Resume a paused (or network-paused) item.
  void resume(String id) {
    final item = _byId(id);
    if (item == null || !item.isPaused) return;
    _set(_replace(id, (i) => i.copyWith(state: UploadItemState.pending, clearError: true)));
    _persist();
    _run();
  }

  /// Cancel an item outright.
  void cancel(String id) {
    final item = _byId(id);
    if (item == null || item.isFinished) return;
    _set(_replace(id, (i) => i.copyWith(state: UploadItemState.cancelled, progress: 0)));
    _tokens[id]?.cancel('cancelled');
    _persist();
  }

  /// Retry a failed or cancelled item (re-queues from the start).
  void retry(String id) {
    final item = _byId(id);
    if (item == null || !(item.isFailed || item.isCancelled)) return;
    if (!item.hasSource) {
      _set(_replace(id, (i) => i.copyWith(state: UploadItemState.failed, error: 'Original file is no longer available.')));
      return;
    }
    _set(_replace(id, (i) => i.copyWith(state: UploadItemState.pending, progress: 0, clearError: true)));
    _persist();
    _run();
  }

  void retryAllFailed() {
    _set(state.items
        .map((i) => i.isFailed && i.hasSource ? i.copyWith(state: UploadItemState.pending, progress: 0, clearError: true) : i)
        .toList());
    _persist();
    _run();
  }

  void resumeAllPaused() {
    _set(state.items
        .map((i) => i.isPaused ? i.copyWith(state: UploadItemState.pending, clearError: true) : i)
        .toList());
    _persist();
    _run();
  }

  /// Pause every in-flight/queued upload at once (TeraBox "Pause All").
  void pauseAll() {
    for (final i in state.items) {
      if (i.isActive) _tokens[i.id]?.cancel('paused');
    }
    _set(state.items
        .map((i) => i.isActive ? i.copyWith(state: UploadItemState.paused, progress: 0, speedBps: 0) : i)
        .toList());
    _persist();
  }

  /// Remove a single finished/failed/cancelled item from the list.
  void remove(String id) {
    final item = _byId(id);
    if (item == null) return;
    if (item.isActive) _tokens[id]?.cancel('removed');
    _set(state.items.where((i) => i.id != id).toList());
    _persist();
  }

  /// Clear completed + cancelled history (keeps active/paused/failed).
  void clearFinished() {
    _set(state.items.where((i) => !i.isFinished).toList());
    _persist();
  }

  /// Clear completed + failed + cancelled, leaving active + paused untouched.
  /// (The caller confirms first if any transfer is still active.)
  void clearAll() {
    _set(state.items.where((i) => i.isActive || i.isPaused).toList());
    _persist();
  }
}

final uploadManagerProvider =
    NotifierProvider<UploadManager, UploadManagerState>(UploadManager.new);
