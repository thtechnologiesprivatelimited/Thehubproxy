import 'dart:io';
import 'dart:typed_data';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';
import 'package:photo_manager/photo_manager.dart';

import '../../core/api_client.dart';
import '../../core/models.dart' show formatBytes;
import 'tg_theme.dart';

/// What the user chose in the attach sheet. `album` carries the ordered files to
/// upload+send as one album; the other actions are single-shot and tell the
/// caller to run its existing location / poll / contact flow.
enum AttachAction { album, location, poll, contact }

class AttachResult {
  final AttachAction action;
  final List<File> files;
  final String caption;

  /// True when the album was picked via the File tab (documents/videos sent as
  /// files) rather than the gallery — drives Telegram-style file-card rendering
  /// (a video sent as a file shows a thumbnail card, not an inline player).
  final bool asFile;
  const AttachResult.album(this.files, {this.caption = '', this.asFile = false}) : action = AttachAction.album;
  const AttachResult.location()
      : action = AttachAction.location,
        files = const [],
        caption = '',
        asFile = false;
  const AttachResult.poll()
      : action = AttachAction.poll,
        files = const [],
        caption = '',
        asFile = false;
  const AttachResult.contact()
      : action = AttachAction.contact,
        files = const [],
        caption = '',
        asFile = false;
}

/// Opens the Telegram-style tabbed attachment sheet. Returns the user's choice,
/// or null if dismissed. Pass [richTabs] false to hide Location/Poll/Contact
/// (e.g. DMs, where the message API has no rich-post types yet).
Future<AttachResult?> showAttachSheet(BuildContext context, {bool richTabs = true}) {
  return showModalBottomSheet<AttachResult>(
    context: context,
    isScrollControlled: true,
    backgroundColor: Colors.transparent,
    barrierColor: const Color(0x66000000),
    builder: (_) => AttachSheet(richTabs: richTabs),
  );
}

class AttachSheet extends StatefulWidget {
  final bool richTabs;
  const AttachSheet({super.key, required this.richTabs});
  @override
  State<AttachSheet> createState() => _AttachSheetState();
}

class _AttachSheetState extends State<AttachSheet> {
  static const _tabGallery = 0, _tabFile = 1, _tabLocation = 2, _tabPoll = 3, _tabContact = 4, _tabMusic = 5;

  int _tab = _tabGallery;

  // Gallery state (device media, reusing the backup permission pattern).
  PermissionState? _perm;
  AssetPathEntity? _album;
  final List<AssetEntity> _assets = [];
  final Map<String, Future<Uint8List?>> _thumbs = {};
  bool _loadingPage = false;
  bool _end = false;

  // Selection — ordered (Telegram numbers by tap order) + a fast id set.
  final List<AssetEntity> _selAssets = [];
  final Set<String> _selIds = {};
  final List<File> _pickedFiles = []; // from the File / Music tabs
  final _caption = TextEditingController();

  bool _resolving = false;

  // Drag-to-expand: at (near) full height the sheet squares its top corners and
  // slides under the status bar, Telegram-style.
  final _dsc = DraggableScrollableController();
  bool _fullscreen = false;

  bool get _hasSelection => _selAssets.isNotEmpty || _pickedFiles.isNotEmpty;
  int get _selCount => _selAssets.length + _pickedFiles.length;

  @override
  void initState() {
    super.initState();
    _dsc.addListener(_onDrag);
    _ensurePermissionAndLoad();
  }

  void _onDrag() {
    if (!_dsc.isAttached) return;
    final full = _dsc.size > 0.92;
    if (full != _fullscreen) setState(() => _fullscreen = full);
  }

  @override
  void dispose() {
    _dsc.dispose();
    _caption.dispose();
    super.dispose();
  }

  // ── Gallery loading ────────────────────────────────────────────────────────

  Future<void> _ensurePermissionAndLoad() async {
    final ps = await PhotoManager.requestPermissionExtend();
    if (!mounted) return;
    setState(() => _perm = ps);
    if (!ps.hasAccess) return;
    final albums = await PhotoManager.getAssetPathList(type: RequestType.common, onlyAll: true);
    if (!mounted) return;
    if (albums.isEmpty) {
      setState(() => _end = true);
      return;
    }
    _album = albums.first;
    await _loadMore();
  }

  Future<void> _loadMore() async {
    if (_loadingPage || _end || _album == null) return;
    setState(() => _loadingPage = true);
    const pageSize = 60;
    final start = _assets.length;
    final batch = await _album!.getAssetListRange(start: start, end: start + pageSize);
    if (!mounted) return;
    setState(() {
      _assets.addAll(batch);
      _end = batch.length < pageSize;
      _loadingPage = false;
    });
  }

  // ── Selection ──────────────────────────────────────────────────────────────

  void _toggle(AssetEntity a) => setState(() {
        if (_selIds.remove(a.id)) {
          _selAssets.removeWhere((x) => x.id == a.id);
        } else {
          _selIds.add(a.id);
          _selAssets.add(a);
        }
      });

  Future<void> _sendSelected() async {
    setState(() => _resolving = true);
    // Resolve all gallery assets to files concurrently — sequential resolution
    // of a multi-image album was the ~5s "nothing happens" stall before send.
    final resolved = await Future.wait(_selAssets.map((a) async => (await a.file) ?? (await a.originFile)));
    final files = <File>[...resolved.whereType<File>(), ..._pickedFiles];
    if (!mounted) return;
    if (files.isEmpty) {
      setState(() => _resolving = false);
      return;
    }
    // "As file" when everything came from the File tab (no gallery assets).
    Navigator.pop(context, AttachResult.album(
      files,
      caption: _caption.text.trim(),
      asFile: _selAssets.isEmpty && _pickedFiles.isNotEmpty,
    ));
  }

  // ── Tabs ─────────────────────────────────────────────────────────────────

  void _selectTab(int i) {
    switch (i) {
      case _tabLocation:
        Navigator.pop(context, const AttachResult.location());
      case _tabPoll:
        Navigator.pop(context, const AttachResult.poll());
      case _tabContact:
        Navigator.pop(context, const AttachResult.contact());
      default:
        setState(() => _tab = i);
        if (i == _tabGallery && _perm == null) _ensurePermissionAndLoad();
    }
  }

  Future<void> _browse(FileType type) async {
    final res = await FilePicker.platform.pickFiles(allowMultiple: true, type: type);
    if (res == null || !mounted) return;
    setState(() {
      for (final f in res.files) {
        final p = f.path;
        if (p != null && !_pickedFiles.any((x) => x.path == p)) _pickedFiles.add(File(p));
      }
    });
  }

  Future<void> _openCamera() async {
    final x = await ImagePicker().pickImage(source: ImageSource.camera, imageQuality: 88, maxWidth: 1920);
    if (x == null || !mounted) return;
    Navigator.pop(context, AttachResult.album([File(x.path)]));
  }

  // ── Build ───────────────────────────────────────────────────────────────

  @override
  Widget build(BuildContext context) {
    // Guarantee clearance below the status bar at full-screen even if the sheet
    // reports no top inset, so the album header stays tappable.
    final topInset = MediaQuery.of(context).padding.top.clamp(24.0, 96.0);
    return DraggableScrollableSheet(
      controller: _dsc,
      initialChildSize: 0.62,
      minChildSize: 0.45,
      maxChildSize: 1.0,
      expand: false,
      builder: (ctx, sc) => ClipRRect(
        // Square the top corners once the sheet reaches the top (full-screen).
        borderRadius: BorderRadius.vertical(top: Radius.circular(_fullscreen ? 0 : 18)),
        child: Container(
          color: Colors.white,
          child: Column(
            children: [
              // Slide the content below the status bar when full-screen.
              AnimatedContainer(duration: const Duration(milliseconds: 120), height: _fullscreen ? topInset : 0),
              Container(
                width: 36,
                height: 4,
                margin: const EdgeInsets.only(top: 8, bottom: 6),
                decoration: BoxDecoration(color: const Color(0xFFD3D3D8), borderRadius: BorderRadius.circular(2)),
              ),
              Expanded(child: _body(sc)),
              SafeArea(
                top: false,
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    if (_hasSelection) _sendBar(),
                    _tabBar(),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _body(ScrollController sc) {
    switch (_tab) {
      case _tabFile:
        return _browsePanel(sc, FileType.any, 'Browse files', Icons.insert_drive_file_rounded, const Color(0xFF7C6CE8));
      case _tabMusic:
        return _browsePanel(sc, FileType.audio, 'Browse music', Icons.music_note_rounded, const Color(0xFFE8556B));
      default:
        return _galleryBody(sc);
    }
  }

  // ── Gallery tab ────────────────────────────────────────────────────────────

  Widget _galleryBody(ScrollController sc) {
    if (_perm != null && !_perm!.hasAccess) return _deniedPanel();
    return Column(
      children: [
        _galleryHeader(),
        Expanded(
          child: NotificationListener<ScrollNotification>(
            onNotification: (n) {
              if (n.metrics.pixels >= n.metrics.maxScrollExtent - 400) _loadMore();
              return false;
            },
            child: GridView.builder(
              controller: sc,
              padding: const EdgeInsets.all(2),
              gridDelegate:
                  const SliverGridDelegateWithFixedCrossAxisCount(crossAxisCount: 3, crossAxisSpacing: 2, mainAxisSpacing: 2),
              itemCount: _assets.length + 1,
              itemBuilder: (_, i) => i == 0 ? _cameraCell() : _assetCell(_assets[i - 1]),
            ),
          ),
        ),
      ],
    );
  }

  /// Telegram-style "Gallery ▾" album selector. Tapping it opens the album list
  /// (Camera, Screenshots, WhatsApp Images, …) to switch the grid's source.
  Widget _galleryHeader() {
    return InkWell(
      onTap: _pickAlbum,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(14, 2, 14, 8),
        child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
          Flexible(
            child: Text(
              _album?.name.isNotEmpty == true ? _album!.name : 'Gallery',
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: tgText(16, color: Tg.title, weight: FontWeight.w600, letterSpacing: 0),
            ),
          ),
          const Icon(Icons.arrow_drop_down_rounded, color: Tg.title),
        ]),
      ),
    );
  }

  Future<void> _pickAlbum() async {
    final albums = await PhotoManager.getAssetPathList(type: RequestType.common);
    if (!mounted || albums.isEmpty) return;
    final picked = await showModalBottomSheet<AssetPathEntity>(
      context: context,
      backgroundColor: Colors.white,
      isScrollControlled: true,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(16))),
      builder: (_) => _AlbumPicker(albums: albums, current: _album),
    );
    if (picked == null || picked.id == _album?.id || !mounted) return;
    setState(() {
      _album = picked;
      _assets.clear();
      _end = false;
    });
    await _loadMore();
  }

  Widget _cameraCell() => GestureDetector(
        onTap: _openCamera,
        child: Container(
          color: const Color(0xFF2B2B30),
          child: const Icon(Icons.photo_camera_rounded, color: Colors.white70, size: 30),
        ),
      );

  Widget _assetCell(AssetEntity a) {
    final selIdx = _selAssets.indexWhere((x) => x.id == a.id);
    final selected = selIdx >= 0;
    final fut = _thumbs.putIfAbsent(a.id, () => a.thumbnailDataWithSize(const ThumbnailSize.square(240)));
    return GestureDetector(
      onTap: () => _toggle(a),
      child: Stack(
        fit: StackFit.expand,
        children: [
          FutureBuilder<Uint8List?>(
            future: fut,
            builder: (_, snap) =>
                snap.data == null ? Container(color: Colors.black12) : Image.memory(snap.data!, fit: BoxFit.cover),
          ),
          if (a.type == AssetType.video)
            Positioned(
              left: 4,
              bottom: 4,
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
                decoration: BoxDecoration(color: Colors.black54, borderRadius: BorderRadius.circular(4)),
                child: Row(mainAxisSize: MainAxisSize.min, children: [
                  const Icon(Icons.play_arrow_rounded, color: Colors.white, size: 13),
                  Text(_fmtDur(a.videoDuration), style: tgText(11, color: Colors.white)),
                ]),
              ),
            ),
          if (selected) Container(color: Tg.accent.withValues(alpha: 0.28)),
          Positioned(top: 6, right: 6, child: _selCircle(selected, selIdx + 1)),
        ],
      ),
    );
  }

  Widget _selCircle(bool selected, int index) {
    return Container(
      width: 24,
      height: 24,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        color: selected ? Tg.accent : const Color(0x33000000),
        border: Border.all(color: Colors.white, width: 1.6),
      ),
      child: selected ? Text('$index', style: tgText(12, color: Colors.white, weight: FontWeight.w700)) : null,
    );
  }

  Widget _deniedPanel() => Center(
        child: Padding(
          padding: const EdgeInsets.all(28),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Icon(Icons.photo_library_outlined, size: 44, color: Tg.subtitle),
              const SizedBox(height: 12),
              Text('Allow photo access to attach from your gallery',
                  textAlign: TextAlign.center, style: tgText(15, color: Tg.subtitle)),
              const SizedBox(height: 16),
              FilledButton(
                style: FilledButton.styleFrom(backgroundColor: Tg.accent),
                onPressed: () async {
                  final again = await PhotoManager.requestPermissionExtend();
                  if (!mounted) return;
                  if (again.hasAccess) {
                    setState(() => _perm = again);
                    await _ensurePermissionAndLoad();
                  } else {
                    await PhotoManager.openSetting();
                  }
                },
                child: const Text('Allow access'),
              ),
            ],
          ),
        ),
      );

  // ── File / Music tab ─────────────────────────────────────────────────────

  Widget _browsePanel(ScrollController sc, FileType type, String label, IconData icon, Color color) {
    return ListView(
      controller: sc,
      padding: const EdgeInsets.fromLTRB(16, 24, 16, 8),
      children: [
        Center(
          child: OutlinedButton.icon(
            style: OutlinedButton.styleFrom(
              foregroundColor: color,
              side: BorderSide(color: color),
              padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
            ),
            onPressed: () => _browse(type),
            icon: Icon(icon),
            label: Text(label, style: tgText(15, color: color, weight: FontWeight.w600)),
          ),
        ),
        const SizedBox(height: 16),
        for (var i = 0; i < _pickedFiles.length; i++) _pickedChip(i),
      ],
    );
  }

  Widget _pickedChip(int i) {
    final f = _pickedFiles[i];
    final name = f.path.split('/').last;
    int size = 0;
    try {
      size = f.lengthSync();
    } catch (_) {}
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Container(
        padding: const EdgeInsets.fromLTRB(10, 8, 6, 8),
        decoration: BoxDecoration(color: Tg.searchBg, borderRadius: BorderRadius.circular(10)),
        child: Row(children: [
          const Icon(Icons.insert_drive_file_rounded, size: 22, color: Tg.accent),
          const SizedBox(width: 8),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(name, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(15, weight: FontWeight.w500)),
                Text(formatBytes(size), style: tgText(13, color: Tg.subtitle)),
              ],
            ),
          ),
          IconButton(
            icon: const Icon(Icons.close_rounded, size: 20, color: Tg.subtitle),
            onPressed: () => setState(() => _pickedFiles.removeAt(i)),
          ),
        ]),
      ),
    );
  }

  // ── Send bar + tab bar ─────────────────────────────────────────────────────

  Widget _sendBar() => Padding(
        padding: const EdgeInsets.fromLTRB(12, 8, 12, 4),
        child: Row(
          children: [
            Expanded(
              child: Container(
                height: 46,
                padding: const EdgeInsets.symmetric(horizontal: 16),
                alignment: Alignment.center,
                decoration: BoxDecoration(color: Tg.searchBg, borderRadius: BorderRadius.circular(23)),
                child: TextField(
                  controller: _caption,
                  style: tgText(15.5, color: Tg.title, letterSpacing: 0),
                  decoration: InputDecoration(
                    isDense: true,
                    border: InputBorder.none,
                    hintText: 'Add a caption...',
                    hintStyle: tgText(15.5, color: Tg.searchText, letterSpacing: 0),
                  ),
                ),
              ),
            ),
            const SizedBox(width: 8),
            GestureDetector(
              onTap: _resolving ? null : _sendSelected,
              child: Container(
                width: 46,
                height: 46,
                alignment: Alignment.center,
                decoration: const BoxDecoration(color: Tg.accent, shape: BoxShape.circle),
                child: _resolving
                    ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                    : Stack(clipBehavior: Clip.none, alignment: Alignment.center, children: [
                        const Icon(Icons.send_rounded, color: Colors.white, size: 22),
                        if (_selCount > 0)
                          Positioned(
                            top: -5,
                            right: -5,
                            child: Container(
                              constraints: const BoxConstraints(minWidth: 18, minHeight: 18),
                              padding: const EdgeInsets.all(3),
                              alignment: Alignment.center,
                              decoration: const BoxDecoration(color: Colors.white, shape: BoxShape.circle),
                              child: Text('$_selCount', style: tgText(11, color: Tg.accent, weight: FontWeight.w700, letterSpacing: 0)),
                            ),
                          ),
                      ]),
              ),
            ),
          ],
        ),
      );

  Widget _tabBar() {
    final items = <Widget>[
      _tabItem(_tabGallery, Icons.photo_rounded, 'Gallery', const Color(0xFF4B7BEC)),
      _tabItem(_tabFile, Icons.insert_drive_file_rounded, 'File', const Color(0xFF7C6CE8)),
      if (widget.richTabs) ...[
        _tabItem(_tabLocation, Icons.location_on_rounded, 'Location', const Color(0xFFE85C5C)),
        _tabItem(_tabPoll, Icons.bar_chart_rounded, 'Poll', const Color(0xFFE8952F)),
        _tabItem(_tabContact, Icons.person_rounded, 'Contact', const Color(0xFF2F9BE8)),
      ],
      _tabItem(_tabMusic, Icons.music_note_rounded, 'Music', const Color(0xFFE8556B)),
    ];
    return Container(
      decoration: const BoxDecoration(border: Border(top: BorderSide(color: Tg.separator))),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.fromLTRB(10, 10, 10, 6),
        child: Row(children: items),
      ),
    );
  }

  Widget _tabItem(int index, IconData icon, String label, Color color) {
    final active = _tab == index;
    return SizedBox(
      width: 76,
      child: InkWell(
        onTap: () => _selectTab(index),
        borderRadius: BorderRadius.circular(12),
        child: Column(
          children: [
            Container(
              width: 54,
              height: 54,
              alignment: Alignment.center,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: color,
                border: active ? Border.all(color: Colors.black.withValues(alpha: 0.35), width: 2) : null,
              ),
              child: Icon(icon, color: Colors.white, size: 25),
            ),
            const SizedBox(height: 6),
            Text(label,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: tgText(12, color: active ? Tg.title : Tg.subtitle, letterSpacing: 0)),
          ],
        ),
      ),
    );
  }

  static String _fmtDur(Duration d) {
    final m = d.inMinutes;
    final s = d.inSeconds % 60;
    return '$m:${s.toString().padLeft(2, '0')}';
  }
}

/// Uploads [files] in order (keeping successes on partial failure), then calls
/// [post] once with the resulting file ids. Shows a toast on partial/total
/// failure. Returns true if at least one file was posted.
Future<bool> uploadAndSendAlbum({
  required WidgetRef ref,
  required List<File> files,
  required ScaffoldMessengerState messenger,
  required Future<void> Function(List<String> fileIds) post,
}) async {
  final api = ref.read(apiClientProvider);
  final ids = <String>[];
  for (final f in files) {
    try {
      final item = await api.uploadFile(file: f);
      ids.add(item.id);
    } catch (_) {
      // skip this file, keep the rest
    }
  }
  if (ids.isEmpty) {
    messenger.showSnackBar(const SnackBar(content: Text('Could not send attachments')));
    return false;
  }
  if (ids.length < files.length) {
    messenger.showSnackBar(SnackBar(content: Text('Sent ${ids.length} of ${files.length}')));
  }
  try {
    await post(ids);
    return true;
  } catch (_) {
    messenger.showSnackBar(const SnackBar(content: Text('Could not send attachments')));
    return false;
  }
}

/// Album chooser for the gallery attach tab — a scrollable list of the device's
/// albums (name · count · cover thumbnail). Returns the tapped album.
class _AlbumPicker extends StatelessWidget {
  final List<AssetPathEntity> albums;
  final AssetPathEntity? current;
  const _AlbumPicker({required this.albums, required this.current});

  @override
  Widget build(BuildContext context) {
    return FractionallySizedBox(
      heightFactor: 0.7,
      child: Column(
        children: [
          const SizedBox(height: 8),
          Container(width: 36, height: 4, decoration: BoxDecoration(color: const Color(0xFFD3D3D8), borderRadius: BorderRadius.circular(2))),
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 10),
            child: Text('Choose album', style: tgText(16, color: Tg.title, weight: FontWeight.w600, letterSpacing: 0)),
          ),
          const Divider(height: 1),
          Expanded(
            child: ListView.builder(
              itemCount: albums.length,
              itemBuilder: (_, i) {
                final a = albums[i];
                return ListTile(
                  onTap: () => Navigator.pop(context, a),
                  leading: ClipRRect(
                    borderRadius: BorderRadius.circular(6),
                    child: _AlbumCover(album: a),
                  ),
                  title: Text(a.name.isNotEmpty ? a.name : 'Album', maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(15.5, color: Tg.title, letterSpacing: 0)),
                  subtitle: FutureBuilder<int>(
                    future: a.assetCountAsync,
                    builder: (_, s) => Text('${s.data ?? '…'}', style: tgText(13, color: Tg.subtitle, letterSpacing: 0)),
                  ),
                  trailing: a.id == current?.id ? const Icon(Icons.check_rounded, color: Tg.accent) : null,
                );
              },
            ),
          ),
        ],
      ),
    );
  }
}

class _AlbumCover extends StatelessWidget {
  final AssetPathEntity album;
  const _AlbumCover({required this.album});
  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: 46,
      height: 46,
      child: FutureBuilder<List<AssetEntity>>(
        future: album.getAssetListRange(start: 0, end: 1),
        builder: (_, s) {
          final first = (s.data?.isNotEmpty ?? false) ? s.data!.first : null;
          if (first == null) return Container(color: const Color(0xFFECECEF));
          return FutureBuilder<Uint8List?>(
            future: first.thumbnailDataWithSize(const ThumbnailSize.square(120)),
            builder: (_, t) => t.data == null
                ? Container(color: const Color(0xFFECECEF))
                : Image.memory(t.data!, width: 46, height: 46, fit: BoxFit.cover),
          );
        },
      ),
    );
  }
}
