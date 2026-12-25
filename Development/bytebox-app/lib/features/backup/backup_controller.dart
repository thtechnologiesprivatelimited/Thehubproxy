import 'dart:convert';
import 'dart:io';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:crypto/crypto.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:photo_manager/photo_manager.dart';

import '../../core/api_client.dart';
import '../../core/concurrency.dart';
import '../files/files_providers.dart';
import 'select/backup_selection.dart';
import 'select/hash_worker.dart';

enum BackupPhase { idle, requesting, noPermission, scanning, syncing, paused, waitingWifi, complete, error }

class BackupState {
  final BackupPhase phase;
  final int total; // eligible assets on device
  final int done; // already backed up
  final int pending; // remaining
  final String? currentName;
  final bool autoEnabled;
  final bool wifiOnly;
  // Which categories to back up. Each device asset maps to exactly one.
  final bool photos;
  final bool videos;
  final bool screenshots;
  final bool downloads;
  final bool audio;
  // When the most recent backup run last completed (null = never).
  final DateTime? lastBackupAt;
  // Count of device assets in each category (regardless of whether the toggle is
  // on), for the Storage Usage breakdown. Keys: photos/videos/audio/screenshots/downloads.
  final Map<String, int> counts;
  // Last user-facing failure message for the most recent run (null = no error).
  final String? error;
  // How many assets failed to back up in the most recent run.
  final int failed;
  // Upload fraction (0..1) of the file currently transferring. 0 when idle or
  // for instant (hash-matched) files that never transfer bytes.
  final double fileProgress;
  // True once a permission re-request was a no-op (OS won't re-prompt) → the
  // only recovery is the system-settings deep-link.
  final bool permanentlyDenied;

  const BackupState({
    this.phase = BackupPhase.idle,
    this.total = 0,
    this.done = 0,
    this.pending = 0,
    this.currentName,
    this.autoEnabled = false,
    this.wifiOnly = true,
    this.photos = true,
    this.videos = true,
    this.screenshots = true,
    this.downloads = false,
    this.audio = false,
    this.lastBackupAt,
    this.counts = const {},
    this.error,
    this.failed = 0,
    this.fileProgress = 0,
    this.permanentlyDenied = false,
  });

  double get progress => total == 0 ? 0 : (done / total).clamp(0.0, 1.0);
  bool get syncing => phase == BackupPhase.syncing;
  bool get isComplete => phase == BackupPhase.complete;
  bool get hasError => error != null;

  /// Ring progress that advances *within* the current file: completed assets
  /// plus the fraction of the one transferring now. Smooth instead of per-file
  /// jumps. Falls back to overall progress when not syncing.
  double get liveProgress {
    if (total == 0) return isComplete ? 1 : 0;
    final base = done + (phase == BackupPhase.syncing ? fileProgress.clamp(0.0, 1.0) : 0.0);
    return (base / total).clamp(0.0, 1.0);
  }

  BackupState copyWith({
    BackupPhase? phase,
    int? total,
    int? done,
    int? pending,
    String? currentName,
    bool? autoEnabled,
    bool? wifiOnly,
    bool? photos,
    bool? videos,
    bool? screenshots,
    bool? downloads,
    bool? audio,
    DateTime? lastBackupAt,
    Map<String, int>? counts,
    String? error,
    bool clearError = false,
    int? failed,
    double? fileProgress,
    bool? permanentlyDenied,
  }) {
    return BackupState(
      phase: phase ?? this.phase,
      total: total ?? this.total,
      done: done ?? this.done,
      pending: pending ?? this.pending,
      currentName: currentName ?? this.currentName,
      autoEnabled: autoEnabled ?? this.autoEnabled,
      wifiOnly: wifiOnly ?? this.wifiOnly,
      photos: photos ?? this.photos,
      videos: videos ?? this.videos,
      screenshots: screenshots ?? this.screenshots,
      downloads: downloads ?? this.downloads,
      audio: audio ?? this.audio,
      lastBackupAt: lastBackupAt ?? this.lastBackupAt,
      counts: counts ?? this.counts,
      error: clearError ? null : (error ?? this.error),
      failed: failed ?? this.failed,
      fileProgress: fileProgress ?? this.fileProgress,
      permanentlyDenied: permanentlyDenied ?? this.permanentlyDenied,
    );
  }
}

/// Drives device photo/video backup: scans the camera roll, uploads what isn't
/// backed up yet (through the dedup pipeline), and persists progress so it never
/// re-uploads. Foreground for now; background WorkManager is a later phase.
class BackupController extends Notifier<BackupState> {
  ApiClient get _api => ref.read(apiClientProvider);
  FlutterSecureStorage get _store => ref.read(secureStorageProvider);

  /// Content-addressed ledger: sha256 (hex) of every blob confirmed on the
  /// server. Keyed by content rather than the device-local asset id, so it
  /// survives a reinstall or a move to a new device — the old asset-id ledger
  /// re-uploaded the entire camera roll in both cases.
  final Set<String> _hashes = {};

  /// Perf cache mapping asset.id → sha256, so a re-scan on the SAME install
  /// doesn't re-hash the whole gallery. Lossy and device-local by design: on a
  /// fresh install it's empty and assets fall through to a hash + probe, which
  /// still transfers zero bytes when the server already holds the content.
  final Map<String, String> _assetHash = {};

  List<AssetEntity> _pending = [];
  bool _stop = false;
  bool _running = false;

  // How many files upload at once during a backup run. Modest because transfers
  // still proxy through the API box today and mobile radios throttle many
  // parallel sockets.
  static const _uploadConcurrency = 3;
  // Byte-progress (0..1) of each currently-transferring file, keyed by its job
  // index. Feeds the aggregate status line while several uploads run in parallel.
  final Map<int, double> _inflight = {};

  // Resume context: whether the in-flight / paused run was an Advanced
  // (explicit-selection) backup. "Resume" must continue the SAME run — falling
  // back to the full-library start() paired a selected `total` with the
  // full-library `_pending`, driving done = total − remaining negative.
  bool _lastWasSelected = false;
  List<AssetEntity> _selAssets = const [];
  List<DocPick> _selDocs = const [];

  static const _kHashes = 'backup.hashes';
  static const _kAssetHash = 'backup.assetHash';
  static const _kAuto = 'backup.auto';
  static const _kWifi = 'backup.wifiOnly';
  static const _kPhotos = 'backup.cat.photos';
  static const _kVideos = 'backup.cat.videos';
  static const _kScreens = 'backup.cat.screenshots';
  static const _kDownloads = 'backup.cat.downloads';
  static const _kAudio = 'backup.cat.audio';
  static const _kLastAt = 'backup.lastAt';

  @override
  BackupState build() {
    _load();
    return const BackupState();
  }

  Future<void> _load() async {
    final auto = (await _store.read(key: _kAuto)) == 'true';
    final wifi = (await _store.read(key: _kWifi)) != 'false';
    // Categories default: photos/videos/screenshots on, downloads off.
    final photos = (await _store.read(key: _kPhotos)) != 'false';
    final videos = (await _store.read(key: _kVideos)) != 'false';
    final screenshots = (await _store.read(key: _kScreens)) != 'false';
    final downloads = (await _store.read(key: _kDownloads)) == 'true';
    final audio = (await _store.read(key: _kAudio)) == 'true';
    final lastAtRaw = await _store.read(key: _kLastAt);
    final lastAt = lastAtRaw == null ? null : DateTime.tryParse(lastAtRaw);
    final hashes = await _store.read(key: _kHashes);
    if (hashes != null) {
      try {
        _hashes.addAll((jsonDecode(hashes) as List).cast<String>());
      } catch (_) {/* ignore corrupt cache */}
    }
    final assetHash = await _store.read(key: _kAssetHash);
    if (assetHash != null) {
      try {
        _assetHash.addAll((jsonDecode(assetHash) as Map).cast<String, String>());
      } catch (_) {/* ignore corrupt cache */}
    }
    state = state.copyWith(
      autoEnabled: auto,
      wifiOnly: wifi,
      photos: photos,
      videos: videos,
      screenshots: screenshots,
      downloads: downloads,
      audio: audio,
      lastBackupAt: lastAt,
    );
  }

  /// Updates the "what gets backed up" category prefs, persists them, then
  /// re-scans so the pending set (and any auto-backup) reflects the new filter.
  Future<void> setCategory({bool? photos, bool? videos, bool? screenshots, bool? downloads, bool? audio}) async {
    state = state.copyWith(photos: photos, videos: videos, screenshots: screenshots, downloads: downloads, audio: audio);
    await _store.write(key: _kPhotos, value: '${state.photos}');
    await _store.write(key: _kVideos, value: '${state.videos}');
    await _store.write(key: _kScreens, value: '${state.screenshots}');
    await _store.write(key: _kDownloads, value: '${state.downloads}');
    await _store.write(key: _kAudio, value: '${state.audio}');
    await scan();
  }

  /// Classifies a device asset into exactly one category and reports whether the
  /// matching toggle is on. Folder path (Android) separates screenshots/downloads;
  /// where path info is unavailable (e.g. iOS) it falls back to photo/video by type.
  bool _included(AssetEntity a) {
    switch (_categoryOf(a)) {
      case 'audio':
        return state.audio;
      case 'downloads':
        return state.downloads;
      case 'videos':
        return state.videos;
      case 'screenshots':
        return state.screenshots;
      default:
        return state.photos;
    }
  }

  /// The single category an asset belongs to (path-based on Android; type-based
  /// fallback elsewhere). Keys match [BackupState.counts].
  String _categoryOf(AssetEntity a) {
    if (a.type == AssetType.audio) return 'audio';
    final path = (a.relativePath ?? '').toLowerCase();
    if (path.contains('download')) return 'downloads';
    if (a.type == AssetType.video) return 'videos';
    if (path.contains('screenshot')) return 'screenshots';
    return 'photos';
  }

  Future<void> _persist() async {
    await _store.write(key: _kHashes, value: jsonEncode(_hashes.toList()));
    await _store.write(key: _kAssetHash, value: jsonEncode(_assetHash));
  }

  /// An asset is already backed up when we know its content hash and that hash
  /// is in the server-confirmed ledger.
  bool _isDone(AssetEntity a) {
    final h = _assetHash[a.id];
    return h != null && _hashes.contains(h);
  }

  /// Prunes ledger hashes the server no longer has, so on-device media whose
  /// cloud copy was deleted becomes pending again and gets re-backed-up. Only
  /// touches hashes for assets currently on this device. Best-effort: on any
  /// network error the ledger is left intact, so it never wrongly re-uploads.
  Future<void> _reconcileLedger(List<AssetEntity> eligible) async {
    final onDevice = <String>{};
    for (final a in eligible) {
      final h = _assetHash[a.id];
      if (h != null && _hashes.contains(h)) onDevice.add(h);
    }
    if (onDevice.isEmpty) return;
    try {
      final present = <String>{};
      final list = onDevice.toList();
      const batch = 500;
      for (var i = 0; i < list.length; i += batch) {
        final end = (i + batch) > list.length ? list.length : i + batch;
        present.addAll(await _api.checkBatch(list.sublist(i, end), backup: true));
      }
      final gone = onDevice.where((h) => !present.contains(h)).toList();
      if (gone.isNotEmpty) {
        _hashes.removeAll(gone);
        await _persist();
      }
    } catch (_) {/* offline / server error — keep the ledger as-is */}
  }

  /// Streaming SHA-256 (hex) so a large video never loads fully into memory.
  Future<String> _sha256(File f) async => (await sha256.bind(f.openRead()).first).toString();

  /// Refreshes the status-line fields from the in-flight upload set. With several
  /// files transferring at once, `currentName` shows the count and `fileProgress`
  /// the mean byte-progress across them (the primary done/total ring is driven
  /// separately by completions and stays exact).
  void _syncInflight() {
    final n = _inflight.length;
    if (n == 0) {
      state = state.copyWith(currentName: null, fileProgress: 0);
      return;
    }
    final avg = _inflight.values.reduce((a, b) => a + b) / n;
    state = state.copyWith(currentName: n == 1 ? '1 file' : '$n files', fileProgress: avg);
  }

  Future<void> setAuto(bool v) async {
    await _store.write(key: _kAuto, value: '$v');
    state = state.copyWith(autoEnabled: v);
    if (v) await scan();
  }

  Future<void> setWifiOnly(bool v) async {
    await _store.write(key: _kWifi, value: '$v');
    state = state.copyWith(wifiOnly: v);
    // Lifting the restriction while parked on "Waiting for Wi-Fi" resumes now.
    if (!v && state.phase == BackupPhase.waitingWifi) await resume();
  }

  /// Whether the device is on an unmetered connection (Wi-Fi/ethernet). On any
  /// detection failure we assume yes, so a flaky check never blocks backup.
  Future<bool> _onWifi() async {
    try {
      final result = await Connectivity().checkConnectivity();
      return result.contains(ConnectivityResult.wifi) || result.contains(ConnectivityResult.ethernet);
    } catch (_) {
      return true;
    }
  }

  /// Action behind the "Allow photo access" button. Re-requests gallery
  /// permission; if the OS grants nothing (a repeat denial won't re-prompt) we
  /// flip to [permanentlyDenied] so the screen can offer the Settings deep-link
  /// instead of a dead button.
  Future<void> requestAccess() async {
    final ps = await PhotoManager.requestPermissionExtend();
    if (ps.hasAccess) {
      state = state.copyWith(permanentlyDenied: false);
      await scan();
    } else {
      state = state.copyWith(phase: BackupPhase.noPermission, permanentlyDenied: true);
    }
  }

  /// Opens the app's system settings so the user can grant photo access after a
  /// permanent denial. On return, the screen's resume hook re-checks.
  Future<void> openSettings() => PhotoManager.openSetting();

  /// Request gallery permission and compute what still needs backing up.
  Future<void> scan() async {
    if (_running) return; // never rescan while a backup loop is in flight
    _lastWasSelected = false; // a fresh scan establishes a regular pending set
    state = state.copyWith(phase: BackupPhase.requesting, clearError: true);
    final ps = await PhotoManager.requestPermissionExtend();
    if (!ps.hasAccess) {
      state = state.copyWith(phase: BackupPhase.noPermission);
      return;
    }
    // Access (re)granted — clear any stale "denied" UI state.
    state = state.copyWith(phase: BackupPhase.scanning, permanentlyDenied: false);
    try {
      // Include audio in the query only when that category is on (audio lives in
      // the MediaStore on Android; iOS has none, so this is a no-op there).
      final reqType = state.audio ? RequestType.all : RequestType.common;
      final albums = await PhotoManager.getAssetPathList(type: reqType, onlyAll: true);
      if (albums.isEmpty) {
        state = state.copyWith(phase: BackupPhase.idle, total: 0, pending: 0, done: 0, counts: const {});
        return;
      }
      final all = albums.first;
      final count = await all.assetCountAsync;
      final assets = count == 0 ? <AssetEntity>[] : await all.getAssetListRange(start: 0, end: count);
      // Per-category counts across the whole library (cheap — no file reads), for
      // the Storage Usage breakdown.
      final counts = <String, int>{};
      for (final a in assets) {
        final c = _categoryOf(a);
        counts[c] = (counts[c] ?? 0) + 1;
      }
      // Only back up the categories the user has enabled.
      final eligible = assets.where(_included).toList();
      // Reconcile the ledger against the server first: if a backed-up file was
      // deleted from the cloud, drop its hash so it's re-protected on this run.
      // The photo is still on-device, so backup must not silently abandon it —
      // that stale ledger is what made a deleted file "lost forever".
      await _reconcileLedger(eligible);
      _pending = eligible.where((a) => !_isDone(a)).toList();
      state = state.copyWith(
        phase: _pending.isEmpty ? BackupPhase.complete : BackupPhase.idle,
        total: eligible.length,
        pending: _pending.length,
        done: eligible.length - _pending.length,
        counts: counts,
      );
    } catch (e) {
      // Surface a scan failure instead of throwing into the void.
      state = state.copyWith(
        phase: BackupPhase.idle,
        error: apiErrorMessage(e, fallback: 'Couldn\'t scan your library. Please try again.'),
      );
      return;
    }
    // Auto-backup: when enabled, a scan flows straight into uploading the pending
    // assets. (Previously scan only counted, so auto-backup never actually ran —
    // manual mode is unaffected because autoEnabled is false there.)
    if (state.autoEnabled && _pending.isNotEmpty) {
      await start();
    }
  }

  /// Upload everything pending. Skips assets that fail (they stay queued for a
  /// later retry) and keeps going. Reentrancy-guarded so two loops can't race.
  Future<void> start() async {
    if (_running) return;
    _lastWasSelected = false; // this is the full-library path
    // Honour "Over Wi-Fi only": never upload over a metered/cellular connection.
    if (state.wifiOnly && !await _onWifi()) {
      state = state.copyWith(phase: BackupPhase.waitingWifi);
      return;
    }
    _running = true;
    _stop = false;
    // Fresh run: forget last run's failure tally so the surface reflects now.
    var failed = 0;
    var backedUp = 0; // assets confirmed to the server this run
    state = state.copyWith(clearError: true, failed: 0);
    try {
      if (_pending.isEmpty) {
        state = state.copyWith(phase: BackupPhase.complete);
        return;
      }
      state = state.copyWith(phase: BackupPhase.syncing);
      // Upload the not-yet-done assets with bounded parallelism. _remaining()
      // (driven by the ledger) keeps the done/total ring exact as files land.
      final queue = List.of(_pending).where((a) => !_isDone(a)).toList();
      _inflight.clear();
      await runPooled<AssetEntity, void>(
        queue,
        (asset, idx) async {
          final name = await asset.titleAsync;
          final label = name.isNotEmpty ? name : 'asset-${asset.id}';
          _inflight[idx] = 0;
          _syncInflight();
          try {
            final file = await asset.originFile;
            if (file == null) return; // unavailable (e.g. not downloaded) — retry later
            final sha = await _sha256(file);
            final size = await file.length();
            // Direct-to-R2 upload: instant-links content the server already has
            // (near-instant re-link on reinstall/device switch), else the bytes
            // stream straight to R2 bypassing this box. Deduped files stay at 0%.
            await _api.uploadResumable(
              file: file,
              sha256: sha,
              size: size,
              name: label,
              backup: true,
              onSendProgress: (sent, totalBytes) {
                if (totalBytes <= 0) return;
                final pct = (sent / totalBytes).clamp(0.0, 1.0);
                // Whole-percent throttle so a big video doesn't fire hundreds of rebuilds.
                if ((pct * 100).floor() == ((_inflight[idx] ?? 0) * 100).floor()) return;
                _inflight[idx] = pct;
                _syncInflight();
              },
            );
            _hashes.add(sha);
            _assetHash[asset.id] = sha;
            backedUp++;
            await _persist();
          } catch (e) {
            // Leave un-backed-up so the next run retries it — but record the failure
            // so it's visible instead of silently swallowed.
            failed++;
            state = state.copyWith(
              failed: failed,
              error: apiErrorMessage(e, fallback: 'Couldn\'t back up "$label".'),
            );
          } finally {
            _inflight.remove(idx);
            state = state.copyWith(done: (state.total - _remaining()).clamp(0, state.total), pending: _remaining().clamp(0, state.total));
            _syncInflight();
          }
        },
        concurrency: _uploadConcurrency,
        stopEarly: () => _stop,
      );
      _inflight.clear();

      // Reconcile the live queue once, after the loop.
      _pending = _pending.where((a) => !_isDone(a)).toList();
      final remaining = _pending.length;
      final phase = _stop
          ? BackupPhase.paused
          : (remaining == 0 ? BackupPhase.complete : BackupPhase.idle);
      // Stamp the last-backup time when this run actually secured something.
      DateTime? lastAt = state.lastBackupAt;
      if (backedUp > 0 && !_stop) {
        lastAt = DateTime.now();
        await _store.write(key: _kLastAt, value: lastAt.toIso8601String());
      }
      // A clean run (no failures) clears any lingering error surface.
      state = state.copyWith(
        phase: phase,
        pending: remaining.clamp(0, state.total),
        done: (state.total - remaining).clamp(0, state.total),
        currentName: null,
        fileProgress: 0,
        clearError: failed == 0,
        failed: failed,
        lastBackupAt: lastAt,
      );
      if (phase == BackupPhase.complete) ref.invalidate(rootListingProvider);
    } finally {
      _running = false;
    }
  }

  int _remaining() => _pending.where((a) => !_isDone(a)).length;

  void pause() => _stop = true;

  /// Continue a paused (or Wi-Fi-parked) backup with the SAME operation that was
  /// running. Resuming an Advanced selection re-runs backupSelected (which skips
  /// already-done items via the ledger, keeping total/done/pending consistent);
  /// a regular run resumes with start().
  Future<void> resume() => _lastWasSelected ? backupSelected(_selAssets, _selDocs) : start();

  /// Advanced Backup Selection: back up an explicit set of media assets +
  /// documents. Reuses the dedup ledger + incremental pipeline:
  ///   1. skip anything already known-backed-up (local ledger, zero network);
  ///   2. hash the rest, then ONE batch check tells us which the account already
  ///      has → skipped without a per-file probe;
  ///   3. upload only genuinely-new content (probe still instant-links globally
  ///      deduped blobs, so only truly-new bytes transfer).
  /// Resumable by design: a paused/failed run leaves the ledger updated, so
  /// re-running only does what's left; completed items never re-upload.
  Future<void> backupSelected(List<AssetEntity> assets, List<DocPick> docs) async {
    if (_running) return;
    // Remember this selection so a pause→resume continues THIS run (not start()).
    _lastWasSelected = true;
    _selAssets = assets;
    _selDocs = docs;
    if (state.wifiOnly && !await _onWifi()) {
      state = state.copyWith(phase: BackupPhase.waitingWifi);
      return;
    }
    _running = true;
    _stop = false;
    final total = assets.length + docs.length;
    var done = 0, failed = 0, backedUp = 0;
    state = state.copyWith(
      phase: BackupPhase.scanning,
      total: total,
      done: 0,
      pending: total,
      failed: 0,
      clearError: true,
      currentName: 'Preparing…',
      fileProgress: 0,
    );
    try {
      // ── Phase 1: drop what the local ledger already confirms, collect the rest.
      final work = <_SelWork>[];
      for (final a in assets) {
        if (_stop) break;
        if (_isDone(a)) {
          done++;
        } else {
          work.add(_SelWork.a(a));
        }
      }
      for (final d in docs) {
        work.add(_SelWork.d(d));
      }
      state = state.copyWith(done: done, pending: total - done);

      // ── Phase 2: hash the remaining items off the UI thread (reuse any cached
      // media hash). Files are resolved on the main isolate (cheap I/O), then the
      // SHA-256 CPU work runs in a background isolate in batches.
      final hashOf = <_SelWork, String>{};
      final needHash = <_SelWork>[];
      final paths = <String>[];
      for (final w in work) {
        if (_stop) break;
        final cached = w.assetId != null ? _assetHash[w.assetId] : null;
        if (cached != null) {
          hashOf[w] = cached;
          continue;
        }
        final f = await w.file();
        if (f == null) {
          done++; // unavailable now (e.g. not downloaded) — retry next run
          continue;
        }
        needHash.add(w);
        paths.add(f.path);
      }
      const hashBatch = 64;
      for (var i = 0; i < paths.length && !_stop; i += hashBatch) {
        final end = (i + hashBatch) > paths.length ? paths.length : i + hashBatch;
        final hashes = await hashFilesInBackground(paths.sublist(i, end));
        for (var j = 0; j < hashes.length; j++) {
          final h = hashes[j];
          if (h != null) {
            hashOf[needHash[i + j]] = h;
          } else {
            failed++;
          }
        }
        state = state.copyWith(
          currentName: 'Preparing… $end/${paths.length}',
          done: done,
          pending: (total - done).clamp(0, total),
          failed: failed,
        );
      }

      // ── Phase 3: one round-trip — which of these does the account already have?
      Set<String> have = {};
      try {
        have = await _api.checkBatch(hashOf.values.toSet().toList(), backup: true);
      } catch (_) {/* fall back to per-file probe below */}
      for (final e in hashOf.entries) {
        if (have.contains(e.value)) {
          _hashes.add(e.value);
          final id = e.key.assetId;
          if (id != null) _assetHash[id] = e.value;
        }
      }
      await _persist();

      // ── Phase 4: upload only genuinely-new content (bounded parallelism).
      state = state.copyWith(phase: BackupPhase.syncing);
      // Entries the account already has just count toward done; the rest upload.
      final toUpload = <MapEntry<_SelWork, String>>[];
      for (final e in hashOf.entries) {
        if (have.contains(e.value) || _hashes.contains(e.value)) {
          done++;
        } else {
          toUpload.add(e);
        }
      }
      state = state.copyWith(done: done, pending: (total - done).clamp(0, total));
      _inflight.clear();
      await runPooled<MapEntry<_SelWork, String>, void>(
        toUpload,
        (e, idx) async {
          final w = e.key;
          final sha = e.value;
          final label = await w.label();
          _inflight[idx] = 0;
          _syncInflight();
          try {
            final f = await w.file();
            if (f == null) return; // unavailable now — retry next run
            final size = await f.length();
            await _api.uploadResumable(
              file: f,
              sha256: sha,
              size: size,
              name: label,
              backup: true,
              onSendProgress: (sent, totalBytes) {
                if (totalBytes <= 0) return;
                final pct = (sent / totalBytes).clamp(0.0, 1.0);
                if ((pct * 100).floor() == ((_inflight[idx] ?? 0) * 100).floor()) return;
                _inflight[idx] = pct;
                _syncInflight();
              },
            );
            _hashes.add(sha);
            if (w.assetId != null) _assetHash[w.assetId!] = sha;
            backedUp++;
            done++;
            await _persist();
          } catch (err) {
            failed++;
            state = state.copyWith(failed: failed, error: apiErrorMessage(err, fallback: 'Couldn\'t back up "$label".'));
          } finally {
            _inflight.remove(idx);
            state = state.copyWith(done: done.clamp(0, total), pending: (total - done).clamp(0, total));
            _syncInflight();
          }
        },
        concurrency: _uploadConcurrency,
        stopEarly: () => _stop,
      );
      _inflight.clear();

      final phase = _stop ? BackupPhase.paused : (failed == 0 ? BackupPhase.complete : BackupPhase.idle);
      DateTime? lastAt = state.lastBackupAt;
      if (backedUp > 0 && !_stop) {
        lastAt = DateTime.now();
        await _store.write(key: _kLastAt, value: lastAt.toIso8601String());
      }
      state = state.copyWith(
        phase: phase,
        done: done,
        pending: (total - done).clamp(0, total),
        currentName: null,
        fileProgress: 0,
        clearError: failed == 0,
        failed: failed,
        lastBackupAt: lastAt,
      );
      if (phase == BackupPhase.complete) ref.invalidate(rootListingProvider);
    } finally {
      _running = false;
    }
  }
}

/// One unit of selection work — a media asset OR a picked document — with a
/// uniform way to read its bytes and display name.
class _SelWork {
  final AssetEntity? asset;
  final DocPick? doc;
  const _SelWork.a(this.asset) : doc = null;
  const _SelWork.d(this.doc) : asset = null;

  String? get assetId => asset?.id;

  Future<File?> file() => asset != null ? asset!.originFile : Future.value(File(doc!.path));

  Future<String> label() async {
    if (doc != null) return doc!.name;
    final t = await asset!.titleAsync;
    return t.isNotEmpty ? t : 'asset-${asset!.id}';
  }
}

final backupProvider = NotifierProvider<BackupController, BackupState>(BackupController.new);
