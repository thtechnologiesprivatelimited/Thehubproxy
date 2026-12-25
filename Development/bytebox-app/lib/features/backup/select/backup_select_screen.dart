import 'dart:io';
import 'dart:typed_data';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:photo_manager/photo_manager.dart';

import '../../../core/models.dart' show formatBytes;
import '../../../theme/tokens.dart';
import '../../../theme/typography.dart';
import '../../../widgets/buttons.dart';
import 'backup_preview_screen.dart';
import 'backup_selection.dart';

/// Advanced Backup Selection — "Choose what to back up".
/// Tab 1: a Terabox-style photo/video gallery (albums, multi-select, select-all).
/// Tab 2: documents added via the system picker / a device folder.
class BackupSelectScreen extends ConsumerStatefulWidget {
  const BackupSelectScreen({super.key});

  @override
  ConsumerState<BackupSelectScreen> createState() => _BackupSelectScreenState();
}

class _BackupSelectScreenState extends ConsumerState<BackupSelectScreen> with SingleTickerProviderStateMixin {
  late final TabController _tabs = TabController(length: 2, vsync: this);

  @override
  void dispose() {
    _tabs.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final sel = ref.watch(backupSelectionProvider);
    return Scaffold(
      backgroundColor: AppColors.canvas,
      appBar: AppBar(
        backgroundColor: AppColors.canvas,
        elevation: 0,
        scrolledUnderElevation: 0,
        title: Text('Back up', style: AppText.title()),
        bottom: TabBar(
          controller: _tabs,
          labelColor: AppColors.primary,
          unselectedLabelColor: AppColors.textSecondary,
          indicatorColor: AppColors.primary,
          labelStyle: AppText.body().copyWith(fontWeight: FontWeight.w700),
          tabs: const [Tab(text: 'Photos & Videos'), Tab(text: 'Files')],
        ),
      ),
      body: TabBarView(
        controller: _tabs,
        children: const [_GalleryTab(), _FilesTab()],
      ),
      bottomNavigationBar: _SelectionBar(sel: sel),
    );
  }
}

/// Sticky bottom bar: live count + size and the "Review backup" CTA.
class _SelectionBar extends ConsumerWidget {
  final BackupSelectionState sel;
  const _SelectionBar({required this.sel});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final size = formatBytes(sel.knownBytes);
    final sizeText = sel.sizing ? '≈ $size' : size;
    return SafeArea(
      top: false,
      child: Container(
        padding: const EdgeInsets.fromLTRB(16, 10, 16, 10),
        decoration: BoxDecoration(
          color: AppColors.surface,
          border: Border(top: BorderSide(color: AppColors.divider)),
        ),
        child: Row(
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    sel.isEmpty ? 'Nothing selected' : '${sel.totalCount} selected',
                    style: AppText.title(),
                  ),
                  if (!sel.isEmpty)
                    Text('$sizeText · ${sel.mediaCount} media · ${sel.docs} files',
                        style: AppText.caption(color: AppColors.textSecondary)),
                ],
              ),
            ),
            const SizedBox(width: 12),
            SizedBox(
              width: 168,
              child: GradientButton(
                label: 'Review backup',
                icon: Icons.arrow_forward_rounded,
                onPressed: sel.isEmpty
                    ? null
                    : () => Navigator.of(context).push(
                          MaterialPageRoute(builder: (_) => const BackupPreviewScreen()),
                        ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

// ─────────────────────────────── Gallery tab ────────────────────────────────

class _GalleryTab extends ConsumerStatefulWidget {
  const _GalleryTab();

  @override
  ConsumerState<_GalleryTab> createState() => _GalleryTabState();
}

class _GalleryTabState extends ConsumerState<_GalleryTab> with AutomaticKeepAliveClientMixin {
  static const _pageSize = 90;

  PermissionState? _perm;
  List<AssetPathEntity> _albums = [];
  AssetPathEntity? _album;
  final List<AssetEntity> _assets = [];
  int _albumTotal = 0;
  bool _loadingPage = false;
  bool _end = false;
  bool _busy = true;
  final Map<String, Future<Uint8List?>> _thumbs = {};

  @override
  bool get wantKeepAlive => true;

  @override
  void initState() {
    super.initState();
    _init();
  }

  Future<void> _init() async {
    final ps = await PhotoManager.requestPermissionExtend();
    if (!mounted) return;
    setState(() => _perm = ps);
    if (!ps.hasAccess) {
      setState(() => _busy = false);
      return;
    }
    final albums = await PhotoManager.getAssetPathList(type: RequestType.common);
    if (!mounted) return;
    _albums = albums;
    await _selectAlbum(albums.isNotEmpty ? albums.first : null);
  }

  Future<void> _selectAlbum(AssetPathEntity? album) async {
    setState(() {
      _album = album;
      _assets.clear();
      _end = false;
      _busy = true;
    });
    if (album == null) {
      setState(() => _busy = false);
      return;
    }
    _albumTotal = await album.assetCountAsync;
    await _loadMore();
    if (mounted) setState(() => _busy = false);
  }

  Future<void> _loadMore() async {
    if (_loadingPage || _end || _album == null) return;
    _loadingPage = true;
    final start = _assets.length;
    final batch = await _album!.getAssetListRange(start: start, end: start + _pageSize);
    if (!mounted) {
      _loadingPage = false;
      return;
    }
    setState(() {
      _assets.addAll(batch);
      _end = _assets.length >= _albumTotal || batch.length < _pageSize;
      _loadingPage = false;
    });
  }

  Future<void> _selectAllInAlbum() async {
    final album = _album;
    if (album == null) return;
    // Load the whole album's metadata (fast — no file reads) and select it.
    final all = _albumTotal == 0 ? <AssetEntity>[] : await album.getAssetListRange(start: 0, end: _albumTotal);
    ref.read(backupSelectionProvider.notifier).addAll(all);
  }

  void _deselectAllInAlbum() {
    ref.read(backupSelectionProvider.notifier).removeAll(_assets.map((a) => a.id).toList());
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    ref.watch(backupSelectionProvider); // rebuild cells on selection change
    final notifier = ref.read(backupSelectionProvider.notifier);

    if (_perm != null && !_perm!.hasAccess) return const _DeniedPanel();
    if (_busy && _assets.isEmpty) {
      return const Center(child: CircularProgressIndicator(color: AppColors.primary));
    }

    return Column(
      children: [
        _albumBar(),
        Expanded(
          child: NotificationListener<ScrollNotification>(
            onNotification: (n) {
              if (n.metrics.pixels >= n.metrics.maxScrollExtent - 600) _loadMore();
              return false;
            },
            child: GridView.builder(
              padding: const EdgeInsets.all(2),
              gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
                crossAxisCount: 3,
                crossAxisSpacing: 2,
                mainAxisSpacing: 2,
              ),
              itemCount: _assets.length,
              itemBuilder: (_, i) {
                final a = _assets[i];
                return _AssetCell(
                  asset: a,
                  selected: notifier.contains(a.id),
                  thumb: _thumbs.putIfAbsent(a.id, () => a.thumbnailDataWithSize(const ThumbnailSize.square(240))),
                  onTap: () => notifier.toggleAsset(a),
                );
              },
            ),
          ),
        ),
      ],
    );
  }

  Widget _albumBar() {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      decoration: BoxDecoration(border: Border(bottom: BorderSide(color: AppColors.divider))),
      child: Row(
        children: [
          Expanded(
            child: InkWell(
              onTap: _pickAlbum,
              borderRadius: BorderRadius.circular(8),
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 4),
                child: Row(
                  children: [
                    Flexible(
                      child: Text(
                        _album?.name ?? 'All',
                        style: AppText.title(),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                    const Icon(Icons.expand_more_rounded, color: AppColors.textSecondary, size: 20),
                  ],
                ),
              ),
            ),
          ),
          TextButton(onPressed: _selectAllInAlbum, child: Text('Select all', style: AppText.caption(color: AppColors.primary))),
          TextButton(onPressed: _deselectAllInAlbum, child: Text('Clear', style: AppText.caption(color: AppColors.textSecondary))),
        ],
      ),
    );
  }

  Future<void> _pickAlbum() async {
    final chosen = await showModalBottomSheet<AssetPathEntity>(
      context: context,
      backgroundColor: AppColors.surface,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(18))),
      builder: (_) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          children: [
            for (final al in _albums)
              ListTile(
                title: Text(al.name, style: AppText.body()),
                trailing: al.id == _album?.id ? const Icon(Icons.check_rounded, color: AppColors.primary) : null,
                onTap: () => Navigator.pop(context, al),
              ),
          ],
        ),
      ),
    );
    if (chosen != null) await _selectAlbum(chosen);
  }
}

class _AssetCell extends StatelessWidget {
  final AssetEntity asset;
  final bool selected;
  final Future<Uint8List?> thumb;
  final VoidCallback onTap;
  const _AssetCell({required this.asset, required this.selected, required this.thumb, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      child: Stack(
        fit: StackFit.expand,
        children: [
          FutureBuilder<Uint8List?>(
            future: thumb,
            builder: (_, snap) => snap.data == null
                ? Container(color: AppColors.divider)
                : Image.memory(snap.data!, fit: BoxFit.cover, gaplessPlayback: true),
          ),
          if (asset.type == AssetType.video)
            Positioned(
              left: 4,
              bottom: 4,
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
                decoration: BoxDecoration(color: Colors.black54, borderRadius: BorderRadius.circular(4)),
                child: Row(mainAxisSize: MainAxisSize.min, children: [
                  const Icon(Icons.play_arrow_rounded, color: Colors.white, size: 12),
                  Text(_dur(asset.videoDuration), style: AppText.caption(color: Colors.white)),
                ]),
              ),
            ),
          if (selected) Container(color: AppColors.primary.withValues(alpha: 0.30)),
          Positioned(
            top: 5,
            right: 5,
            child: Container(
              width: 22,
              height: 22,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: selected ? AppColors.primary : Colors.black26,
                border: Border.all(color: Colors.white, width: 1.6),
              ),
              child: selected ? const Icon(Icons.check_rounded, color: Colors.white, size: 15) : null,
            ),
          ),
        ],
      ),
    );
  }

  static String _dur(Duration d) {
    final m = d.inMinutes;
    final s = d.inSeconds % 60;
    return '$m:${s.toString().padLeft(2, '0')}';
  }
}

class _DeniedPanel extends StatelessWidget {
  const _DeniedPanel();

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(28),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Icon(Icons.photo_library_outlined, size: 44, color: AppColors.textSecondary),
            const SizedBox(height: 14),
            Text('Photo access needed', style: AppText.title()),
            const SizedBox(height: 6),
            Text('Allow access to your photos to choose what to back up.',
                textAlign: TextAlign.center, style: AppText.body(color: AppColors.textSecondary)),
            const SizedBox(height: 16),
            GradientButton(
              label: 'Open Settings',
              icon: Icons.settings_rounded,
              onPressed: PhotoManager.openSetting,
            ),
          ],
        ),
      ),
    );
  }
}

// ──────────────────────────────── Files tab ─────────────────────────────────

enum _DocSort { name, size, date }

class _FilesTab extends ConsumerStatefulWidget {
  const _FilesTab();

  @override
  ConsumerState<_FilesTab> createState() => _FilesTabState();
}

class _FilesTabState extends ConsumerState<_FilesTab> with AutomaticKeepAliveClientMixin {
  final _search = TextEditingController();
  String _query = '';
  _DocSort _sort = _DocSort.name;
  bool _asc = true;
  bool _busy = false;

  @override
  bool get wantKeepAlive => true;

  @override
  void initState() {
    super.initState();
    _search.addListener(() => setState(() => _query = _search.text.trim().toLowerCase()));
  }

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  Future<void> _addFiles() async {
    setState(() => _busy = true);
    try {
      final res = await FilePicker.platform.pickFiles(allowMultiple: true, withData: false);
      if (res != null) {
        final picks = <DocPick>[];
        for (final f in res.files) {
          if (f.path == null) continue;
          picks.add(DocPick(path: f.path!, name: f.name, sizeBytes: f.size));
        }
        ref.read(backupSelectionProvider.notifier).addDocs(picks);
      }
    } catch (_) {/* user cancelled / picker error */}
    if (mounted) setState(() => _busy = false);
  }

  Future<void> _addFolder() async {
    setState(() => _busy = true);
    try {
      final dir = await FilePicker.platform.getDirectoryPath();
      if (dir != null) {
        final picks = <DocPick>[];
        final d = Directory(dir);
        if (await d.exists()) {
          await for (final e in d.list(recursive: true, followLinks: false)) {
            if (e is File) {
              try {
                final st = await e.stat();
                picks.add(DocPick(
                  path: e.path,
                  name: e.uri.pathSegments.isNotEmpty ? e.uri.pathSegments.last : e.path,
                  sizeBytes: st.size,
                  modifiedMs: st.modified.millisecondsSinceEpoch,
                ));
              } catch (_) {/* skip unreadable */}
            }
          }
        }
        ref.read(backupSelectionProvider.notifier).addDocs(picks);
      }
    } catch (_) {/* SAF cancelled / unsupported */}
    if (mounted) setState(() => _busy = false);
  }

  List<DocPick> _visible(List<DocPick> docs) {
    final out = docs.where((d) => _query.isEmpty || d.name.toLowerCase().contains(_query)).toList();
    out.sort((a, b) {
      int c;
      switch (_sort) {
        case _DocSort.name:
          c = a.name.toLowerCase().compareTo(b.name.toLowerCase());
        case _DocSort.size:
          c = a.sizeBytes.compareTo(b.sizeBytes);
        case _DocSort.date:
          c = (a.modifiedMs ?? 0).compareTo(b.modifiedMs ?? 0);
      }
      return _asc ? c : -c;
    });
    return out;
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    ref.watch(backupSelectionProvider);
    final notifier = ref.read(backupSelectionProvider.notifier);
    final docs = _visible(notifier.selectedDocs());

    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 10, 12, 6),
          child: Row(
            children: [
              Expanded(
                child: GlassButton(label: 'Add files', icon: Icons.note_add_rounded, onPressed: _busy ? null : _addFiles),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: GlassButton(label: 'Add folder', icon: Icons.create_new_folder_rounded, onPressed: _busy ? null : _addFolder),
              ),
            ],
          ),
        ),
        if (notifier.selectedDocs().isNotEmpty) _searchSortRow(),
        Expanded(
          child: notifier.selectedDocs().isEmpty
              ? _empty()
              : ListView.builder(
                  padding: const EdgeInsets.fromLTRB(12, 4, 12, 20),
                  itemCount: docs.length,
                  itemBuilder: (_, i) {
                    final d = docs[i];
                    return _DocRow(doc: d, onRemove: () => notifier.removeDoc(d.path));
                  },
                ),
        ),
      ],
    );
  }

  Widget _searchSortRow() {
    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 2, 12, 4),
      child: Row(
        children: [
          Expanded(
            child: SizedBox(
              height: 40,
              child: TextField(
                controller: _search,
                style: AppText.body(),
                decoration: InputDecoration(
                  isDense: true,
                  hintText: 'Search files',
                  hintStyle: AppText.body(color: AppColors.textSecondary),
                  prefixIcon: const Icon(Icons.search_rounded, size: 18, color: AppColors.textSecondary),
                  filled: true,
                  fillColor: AppColors.surface,
                  contentPadding: const EdgeInsets.symmetric(vertical: 0, horizontal: 10),
                  border: OutlineInputBorder(borderRadius: BorderRadius.circular(12), borderSide: BorderSide.none),
                ),
              ),
            ),
          ),
          PopupMenuButton<_DocSort>(
            icon: const Icon(Icons.sort_rounded, color: AppColors.textSecondary),
            onSelected: (v) => setState(() {
              if (_sort == v) {
                _asc = !_asc;
              } else {
                _sort = v;
                _asc = true;
              }
            }),
            itemBuilder: (_) => [
              PopupMenuItem(value: _DocSort.name, child: Text('Name${_sort == _DocSort.name ? (_asc ? ' ↑' : ' ↓') : ''}')),
              PopupMenuItem(value: _DocSort.size, child: Text('Size${_sort == _DocSort.size ? (_asc ? ' ↑' : ' ↓') : ''}')),
              PopupMenuItem(value: _DocSort.date, child: Text('Date${_sort == _DocSort.date ? (_asc ? ' ↑' : ' ↓') : ''}')),
            ],
          ),
        ],
      ),
    );
  }

  Widget _empty() {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(28),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Icon(Icons.folder_open_rounded, size: 44, color: AppColors.textSecondary),
            const SizedBox(height: 12),
            Text('No files added yet', style: AppText.title()),
            const SizedBox(height: 6),
            Text('Add documents or a whole folder to include them in this backup.',
                textAlign: TextAlign.center, style: AppText.body(color: AppColors.textSecondary)),
          ],
        ),
      ),
    );
  }
}

class _DocRow extends StatelessWidget {
  final DocPick doc;
  final VoidCallback onRemove;
  const _DocRow({required this.doc, required this.onRemove});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Row(
        children: [
          Container(
            width: 40,
            height: 40,
            decoration: BoxDecoration(color: AppColors.primary.withValues(alpha: 0.10), borderRadius: BorderRadius.circular(10)),
            child: const Icon(Icons.insert_drive_file_rounded, color: AppColors.primary, size: 20),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(doc.name, style: AppText.body(), maxLines: 1, overflow: TextOverflow.ellipsis),
                const SizedBox(height: 2),
                Text(formatBytes(doc.sizeBytes), style: AppText.caption(color: AppColors.textSecondary)),
              ],
            ),
          ),
          IconButton(
            icon: const Icon(Icons.close_rounded, size: 18, color: AppColors.textSecondary),
            onPressed: onRemove,
          ),
        ],
      ),
    );
  }
}
