import 'package:cached_network_image/cached_network_image.dart';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/api_client.dart';
import '../../../core/models.dart';
import '../../../theme/tokens.dart';
import '../../../theme/typography.dart';
import '../../../widgets/aurora_background.dart';
import '../../../widgets/file_tiles.dart' show iconForKind;
import '../../files/files_providers.dart';

/// Backup → Restore, backed by the permanent vault. Lists every backed-up file of
/// ANY kind (photos, videos, docs, audio, archives, apps) — including ones deleted
/// from Files — and lets the user pick which to recover back into their in-app
/// ByteBox Files (undelete into the original folder), or remove from the vault
/// entirely. A local copy on the phone is available via Files → ⋮ → Save to device.
class RestoreScreen extends ConsumerStatefulWidget {
  const RestoreScreen({super.key});

  @override
  ConsumerState<RestoreScreen> createState() => _RestoreScreenState();
}

class _RestoreScreenState extends ConsumerState<RestoreScreen> {
  List<FileItem> _items = [];
  Map<String, String>? _headers;
  final Set<String> _selected = {};
  bool _loading = true;
  bool _removing = false;
  bool _restoring = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final api = ref.read(apiClientProvider);
      final headers = await api.authHeaders();
      final items = await api.mediaFiles();
      if (!mounted) return;
      setState(() {
        _headers = headers;
        _items = items;
        _loading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _error = 'Could not load your backup';
        _loading = false;
      });
    }
  }

  bool get _allSelected => _items.isNotEmpty && _selected.length == _items.length;

  void _toggleSelectAll() {
    setState(() {
      if (_allSelected) {
        _selected.clear();
      } else {
        _selected
          ..clear()
          ..addAll(_items.map((f) => f.id));
      }
    });
  }

  void _toggle(String id) {
    setState(() {
      if (!_selected.remove(id)) _selected.add(id);
    });
  }

  Future<void> _restore() async {
    if (_selected.isEmpty || _restoring || _removing) return;
    final ids = _selected.toList();
    setState(() => _restoring = true);
    final api = ref.read(apiClientProvider);
    final messenger = ScaffoldMessenger.of(context);
    // Recover each selected file back into the in-app Files tab (undelete into its
    // original folder). Items still live in Files return 404 — nothing to recover.
    var recovered = 0;
    var alreadyThere = 0;
    for (final id in ids) {
      try {
        await api.restoreFile(id);
        recovered++;
      } on DioException catch (e) {
        if (e.response?.statusCode == 404) alreadyThere++;
      } catch (_) {/* skip this one, keep going */}
    }
    if (!mounted) return;
    // Recovered files reappear in Files / Recent / Starred.
    ref.invalidate(rootListingProvider);
    ref.invalidate(recentProvider);
    ref.invalidate(starredProvider);
    setState(() {
      _selected.clear();
      _restoring = false;
    });
    final msg = alreadyThere > 0 && recovered == 0
        ? 'Already in your Files'
        : alreadyThere > 0
            ? 'Recovered $recovered to Files · $alreadyThere already there'
            : 'Recovered $recovered ${recovered == 1 ? 'file' : 'files'} to your Files';
    messenger.showSnackBar(SnackBar(content: Text(msg)));
  }

  Future<void> _removeSelected() async {
    if (_selected.isEmpty || _removing) return;
    final ids = _selected.toList();
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: AppColors.surface,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.card)),
        title: Text('Remove from backup?', style: AppText.title()),
        content: Text(
          'This removes ${ids.length} ${ids.length == 1 ? 'item' : 'items'} from your backup. '
          'Items no longer in Files are permanently deleted and their storage is freed. This can\'t be undone.',
          style: AppText.body(color: AppColors.textSecondary),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text('Cancel', style: AppText.body(color: AppColors.textSecondary))),
          TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text('Remove', style: AppText.body(color: AppColors.danger).copyWith(fontWeight: FontWeight.w700))),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    setState(() => _removing = true);
    final api = ref.read(apiClientProvider);
    final messenger = ScaffoldMessenger.of(context);
    var removed = 0;
    for (final id in ids) {
      try {
        await api.removeFromBackup(id);
        removed++;
      } catch (_) {/* keep going; report the count */}
    }
    if (!mounted) return;
    // Drop the attempted ids from the list (rare failures reconcile on next load).
    setState(() {
      _items = _items.where((f) => !ids.contains(f.id)).toList();
      _selected.clear();
      _removing = false;
    });
    messenger.showSnackBar(SnackBar(content: Text('Removed $removed from backup')));
  }

  @override
  Widget build(BuildContext context) {
    return AuroraScaffold(
      appBar: AppBar(
        title: Text('Restore', style: AppText.title()),
        actions: [
          if (!_loading && _error == null && _items.isNotEmpty) ...[
            if (_selected.isNotEmpty)
              IconButton(
                icon: const Icon(Icons.delete_outline_rounded, color: AppColors.danger),
                tooltip: 'Remove from backup',
                onPressed: _removing ? null : _removeSelected,
              ),
            TextButton(
              onPressed: _toggleSelectAll,
              child: Text(
                _allSelected ? 'Clear' : 'Select all',
                style: AppText.body(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700),
              ),
            ),
          ],
        ],
      ),
      body: _body(),
      bottomNavigationBar: _bottomBar(),
    );
  }

  Widget _body() {
    if (_loading) return const Center(child: CircularProgressIndicator(color: AppColors.primary));
    if (_error != null) {
      return Center(child: Text(_error!, style: AppText.body(color: AppColors.textSecondary)));
    }
    if (_items.isEmpty) return _empty();
    final api = ref.read(apiClientProvider);
    final totalBytes = _items.fold<int>(0, (s, f) => s + f.sizeBytes);
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
          child: Row(
            children: [
              Expanded(
                child: Text(
                  'Your backup — ${_items.length} ${_items.length == 1 ? 'item' : 'items'} · ${formatBytes(totalBytes)}. '
                  'Pick what to recover back into your Files.',
                  style: AppText.caption(),
                ),
              ),
            ],
          ),
        ),
        Expanded(
          child: GridView.builder(
            padding: const EdgeInsets.fromLTRB(12, 6, 12, 12),
            gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
              crossAxisCount: 3,
              crossAxisSpacing: 6,
              mainAxisSpacing: 6,
            ),
            itemCount: _items.length,
            itemBuilder: (_, i) => _tile(api, _items[i]),
          ),
        ),
      ],
    );
  }

  Widget _tile(ApiClient api, FileItem f) {
    final selected = _selected.contains(f.id);
    final isMedia = f.isImage || f.isVideo;
    return GestureDetector(
      onTap: (_removing || _restoring) ? null : () => _toggle(f.id),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(8),
        child: Stack(
          fit: StackFit.expand,
          children: [
            if (isMedia)
              CachedNetworkImage(
                imageUrl: f.isVideo ? api.filePosterUrl(f.id) : api.fileContentUrl(f.id),
                httpHeaders: _headers,
                fit: BoxFit.cover,
                placeholder: (_, _) => Container(color: AppColors.divider),
                errorWidget: (_, _, _) => _iconTile(f),
              )
            else
              _iconTile(f),
            if (f.isVideo)
              const Center(child: Icon(Icons.play_circle_fill_rounded, color: Colors.white70, size: 28)),
            if (selected) Container(color: AppColors.primary.withValues(alpha: 0.28)),
            Positioned(
              top: 6,
              right: 6,
              child: Icon(
                selected ? Icons.check_circle_rounded : Icons.circle_outlined,
                color: selected ? AppColors.primary : Colors.white,
                size: 22,
              ),
            ),
          ],
        ),
      ),
    );
  }

  // Non-media (and thumbnail-fallback) tile: kind icon + filename.
  Widget _iconTile(FileItem f) => Container(
        color: AppColors.surface,
        padding: const EdgeInsets.all(8),
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Icon(iconForKind(f.kind), color: AppColors.primary, size: 30),
            const SizedBox(height: 6),
            Text(f.name, maxLines: 2, overflow: TextOverflow.ellipsis, textAlign: TextAlign.center, style: AppText.caption()),
          ],
        ),
      );

  Widget? _bottomBar() {
    if (_loading || _error != null || _items.isEmpty) return null;
    return SafeArea(
      minimum: const EdgeInsets.fromLTRB(16, 8, 16, 12),
      child: SizedBox(
        height: 52,
        child: FilledButton(
          style: FilledButton.styleFrom(
            backgroundColor: AppColors.primary,
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.card)),
          ),
          onPressed: _selected.isEmpty || _removing || _restoring ? null : _restore,
          child: Text(
            _restoring
                ? 'Recovering…'
                : _selected.isEmpty
                    ? 'Select files to restore'
                    : 'Restore ${_selected.length} to Files',
            style: AppText.body(color: Colors.white).copyWith(fontWeight: FontWeight.w700),
          ),
        ),
      ),
    );
  }

  Widget _empty() => Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              width: 84,
              height: 84,
              decoration: BoxDecoration(color: AppColors.bannerTint, borderRadius: BorderRadius.circular(26)),
              child: const Icon(Icons.cloud_download_outlined, size: 38, color: AppColors.primary),
            ),
            const SizedBox(height: 18),
            Text('Nothing in your backup yet', style: AppText.h2()),
            const SizedBox(height: 6),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 40),
              child: Text(
                'Files you back up show up here — recover them into your Files anytime, even after deleting.',
                textAlign: TextAlign.center,
                style: AppText.body(color: AppColors.textSecondary),
              ),
            ),
          ],
        ),
      );
}
