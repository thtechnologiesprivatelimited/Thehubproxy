import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:photo_manager/photo_manager.dart';

/// A picked document (system file picker / SAF). Its byte size is known at pick
/// time, so it counts toward the backup total immediately.
class DocPick {
  final String path;
  final String name;
  final int sizeBytes;
  final int? modifiedMs;
  const DocPick({required this.path, required this.name, required this.sizeBytes, this.modifiedMs});
}

/// Immutable snapshot the UI watches. Kept deliberately small — the heavy
/// collections live as fields on the notifier so a toggle is O(1) and never
/// copies a 20k-item set. [rev] bumps on every change to drive rebuilds.
class BackupSelectionState {
  final int rev;
  final int images;
  final int videos;
  final int audios;
  final int docs;

  /// Sum of resolved media sizes + all doc sizes, in bytes.
  final int knownBytes;

  /// Selected media whose byte size hasn't finished computing yet.
  final int unsized;

  const BackupSelectionState({
    this.rev = 0,
    this.images = 0,
    this.videos = 0,
    this.audios = 0,
    this.docs = 0,
    this.knownBytes = 0,
    this.unsized = 0,
  });

  int get mediaCount => images + videos + audios;
  int get totalCount => mediaCount + docs;
  bool get isEmpty => totalCount == 0;

  /// True while media sizes are still resolving in the background — the UI shows
  /// the total as "≈" / "calculating" during this window.
  bool get sizing => unsized > 0;

  @override
  bool operator ==(Object other) => other is BackupSelectionState && other.rev == rev;
  @override
  int get hashCode => rev;
}

/// Holds the user's explicit backup selection (media assets + documents) and
/// derives live counts + total size without re-scanning. Toggles mutate the
/// backing collections in place and only rebuild a lightweight snapshot, so it
/// stays smooth with tens of thousands of items.
class BackupSelection extends Notifier<BackupSelectionState> {
  final Set<String> _ids = {}; // selected media asset ids
  final Map<String, AssetEntity> _assets = {}; // id -> asset (selected only)
  final Map<String, int> _sizes = {}; // assetId -> bytes (resolved)
  final Map<String, DocPick> _docs = {}; // path -> doc

  // Incrementally-maintained counters (avoid O(n) recompute per toggle).
  int _images = 0, _videos = 0, _audios = 0;
  int _mediaBytes = 0; // resolved media bytes only
  int _docBytes = 0;
  int _unsized = 0;
  int _rev = 0;

  // Cancels an in-flight size sweep when the selection is cleared/replaced.
  int _sizeGen = 0;
  bool _notifyScheduled = false;

  @override
  BackupSelectionState build() => const BackupSelectionState();

  bool contains(String id) => _ids.contains(id);
  bool containsDoc(String path) => _docs.containsKey(path);

  List<AssetEntity> selectedAssets() => _assets.values.toList(growable: false);
  List<DocPick> selectedDocs() => _docs.values.toList(growable: false);

  int _bucket(AssetType t) => switch (t) {
        AssetType.video => 1,
        AssetType.audio => 2,
        _ => 0, // image / other
      };

  void toggleAsset(AssetEntity a) {
    if (_ids.remove(a.id)) {
      _assets.remove(a.id);
      _decType(a.type);
      final sz = _sizes.remove(a.id);
      if (sz != null) {
        _mediaBytes -= sz;
      } else {
        _unsized = (_unsized - 1).clamp(0, 1 << 30);
      }
    } else {
      _ids.add(a.id);
      _assets[a.id] = a;
      _incType(a.type);
      _unsized++;
      _resolveSize(a, _sizeGen);
    }
    _emit();
  }

  /// Add every asset not already selected (Select All). Sizes resolve in the
  /// background so the UI stays responsive even for a huge library.
  void addAll(List<AssetEntity> assets) {
    final gen = _sizeGen;
    final toSize = <AssetEntity>[];
    for (final a in assets) {
      if (_ids.add(a.id)) {
        _assets[a.id] = a;
        _incType(a.type);
        _unsized++;
        toSize.add(a);
      }
    }
    _emit();
    _resolveSizes(toSize, gen);
  }

  /// Remove the given assets from the selection (Deselect All within an album).
  void removeAll(Iterable<String> ids) {
    for (final id in ids) {
      final a = _assets.remove(id);
      if (a != null && _ids.remove(id)) {
        _decType(a.type);
        final sz = _sizes.remove(id);
        if (sz != null) {
          _mediaBytes -= sz;
        } else {
          _unsized = (_unsized - 1).clamp(0, 1 << 30);
        }
      }
    }
    _emit();
  }

  void addDocs(List<DocPick> picks) {
    var changed = false;
    for (final d in picks) {
      if (_docs.containsKey(d.path)) continue;
      _docs[d.path] = d;
      _docBytes += d.sizeBytes;
      changed = true;
    }
    if (changed) _emit();
  }

  void removeDoc(String path) {
    final d = _docs.remove(path);
    if (d != null) {
      _docBytes -= d.sizeBytes;
      _emit();
    }
  }

  /// Clears media but keeps documents (used by the gallery's "Deselect all").
  void clearMedia() {
    _sizeGen++; // cancel any running size sweep
    _ids.clear();
    _assets.clear();
    _sizes.clear();
    _images = _videos = _audios = 0;
    _mediaBytes = 0;
    _unsized = 0;
    _emit();
  }

  /// Full reset (after a backup starts, or on cancel).
  void clear() {
    _sizeGen++;
    _ids.clear();
    _assets.clear();
    _sizes.clear();
    _docs.clear();
    _images = _videos = _audios = 0;
    _mediaBytes = 0;
    _docBytes = 0;
    _unsized = 0;
    _emit();
  }

  void _incType(AssetType t) => switch (_bucket(t)) { 1 => _videos++, 2 => _audios++, _ => _images++ };
  void _decType(AssetType t) => switch (_bucket(t)) { 1 => _videos--, 2 => _audios--, _ => _images-- };

  Future<void> _resolveSizes(List<AssetEntity> assets, int gen) async {
    for (var i = 0; i < assets.length; i++) {
      if (gen != _sizeGen) return; // selection was cleared/replaced — abandon
      await _resolveSize(assets[i], gen, emit: false);
      // Coalesce UI updates: refresh the running total every 40 items.
      if (i % 40 == 39) _emitThrottled();
    }
    _emit();
  }

  Future<void> _resolveSize(AssetEntity a, int gen, {bool emit = true}) async {
    if (_sizes.containsKey(a.id)) return;
    int? bytes;
    try {
      final f = await a.file;
      if (f != null) bytes = await f.length();
    } catch (_) {/* asset unavailable (not downloaded / permission) — leave unsized */}
    if (gen != _sizeGen || !_ids.contains(a.id)) return; // deselected meanwhile
    if (bytes != null) {
      _sizes[a.id] = bytes;
      _mediaBytes += bytes;
    }
    _unsized = (_unsized - 1).clamp(0, 1 << 30);
    if (emit) _emitThrottled();
  }

  void _emit() {
    _rev++;
    state = BackupSelectionState(
      rev: _rev,
      images: _images,
      videos: _videos,
      audios: _audios,
      docs: _docs.length,
      knownBytes: _mediaBytes + _docBytes,
      unsized: _unsized,
    );
  }

  // Coalesces a burst of background size resolutions into one rebuild per frame-ish.
  void _emitThrottled() {
    if (_notifyScheduled) return;
    _notifyScheduled = true;
    Future.delayed(const Duration(milliseconds: 150), () {
      _notifyScheduled = false;
      _emit();
    });
  }
}

final backupSelectionProvider =
    NotifierProvider<BackupSelection, BackupSelectionState>(BackupSelection.new);
