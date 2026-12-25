import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../share/share_link.dart';
import 'file_actions.dart';
import 'file_ops_ui.dart';
import 'files_providers.dart';

/// Drive-style multi-selection shared by every file-list screen. Mix into a
/// [ConsumerState] to get selection state, the bulk operations (which reuse the
/// existing single-file API calls and pickers — no duplicate logic), and a
/// ready-made [SelectionToolbar] via [buildSelectionToolbar].
///
/// Long-press a row to [startSelectFile]/[startSelectFolder]; tapping rows then
/// toggles. The three-dot menu and the toolbar "More" (single selection only)
/// still open the existing [showFileActions] sheet.
mixin FileSelectionMixin<T extends ConsumerStatefulWidget> on ConsumerState<T> {
  final Set<String> selFileIds = {};
  final Set<String> selFolderIds = {};
  bool selectionMode = false;

  int get selCount => selFileIds.length + selFolderIds.length;
  bool get singleSelection => selCount == 1;
  bool isFileSelected(String id) => selFileIds.contains(id);
  bool isFolderSelected(String id) => selFolderIds.contains(id);

  /// Invalidate the data this screen shows after a mutation. Defaults to the
  /// common listings; screens with a local future (search, a folder listing)
  /// override to refresh their own state too.
  void onSelectionMutated() {
    ref.invalidate(rootListingProvider);
    ref.invalidate(recentProvider);
    ref.invalidate(starredProvider);
  }

  /// Enter selection mode with nothing selected yet (for an explicit "Select"
  /// affordance; long-press is the primary entry point).
  void enterSelectionMode() => setState(() => selectionMode = true);

  void startSelectFile(String id) => setState(() {
        selectionMode = true;
        selFileIds.add(id);
      });

  void startSelectFolder(String id) => setState(() {
        selectionMode = true;
        selFolderIds.add(id);
      });

  void toggleFile(String id) => setState(() {
        if (!selFileIds.remove(id)) selFileIds.add(id);
        if (selCount == 0) selectionMode = false;
      });

  void toggleFolder(String id) => setState(() {
        if (!selFolderIds.remove(id)) selFolderIds.add(id);
        if (selCount == 0) selectionMode = false;
      });

  void exitSelection() => setState(() {
        selectionMode = false;
        selFileIds.clear();
        selFolderIds.clear();
      });

  void selectAll(List<FileItem> files, List<Folder> folders) => setState(() {
        selectionMode = true;
        selFileIds
          ..clear()
          ..addAll(files.map((f) => f.id));
        selFolderIds
          ..clear()
          ..addAll(folders.map((f) => f.id));
      });

  // ── Resolution helpers ──────────────────────────────────────────────────────
  List<FileItem> _selFiles(List<FileItem> files) => files.where((f) => selFileIds.contains(f.id)).toList();

  FileItem? _fileById(List<FileItem> files, String id) {
    for (final f in files) {
      if (f.id == id) return f;
    }
    return null;
  }

  Folder? _folderById(List<Folder> folders, String id) {
    for (final f in folders) {
      if (f.id == id) return f;
    }
    return null;
  }

  Future<bool?> _confirm(String message, String confirm) => showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          backgroundColor: AppColors.surface,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.card)),
          content: Text(message, style: AppText.body(color: AppColors.textSecondary)),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text('Cancel', style: AppText.body(color: AppColors.textSecondary))),
            TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text(confirm, style: AppText.body(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700))),
          ],
        ),
      );

  // ── Bulk operations (reuse existing single-file endpoints) ───────────────────

  Future<void> _delete() async {
    final messenger = ScaffoldMessenger.of(context);
    final n = selCount;
    if (n == 0) return;
    final ok = await _confirm('Move $n item${n == 1 ? '' : 's'} to the recycle bin?', 'Delete');
    if (ok != true) return;
    final api = ref.read(apiClientProvider);
    for (final id in selFileIds.toList()) {
      try {
        await api.deleteFile(id);
      } catch (_) {/* best effort */}
    }
    for (final id in selFolderIds.toList()) {
      try {
        await api.deleteFolder(id);
      } catch (_) {/* best effort */}
    }
    ref.invalidate(trashProvider);
    onSelectionMutated();
    exitSelection();
    messenger.showSnackBar(SnackBar(content: Text('$n moved to recycle bin')));
  }

  Future<void> _move() async {
    final messenger = ScaffoldMessenger.of(context);
    final n = selCount;
    if (n == 0) return;
    final target = await pickDestinationFolder(context, ref);
    if (target == null) return;
    final api = ref.read(apiClientProvider);
    for (final id in selFileIds.toList()) {
      try {
        await api.moveFile(id, folderId: target.folderId);
      } catch (_) {/* best effort */}
    }
    for (final id in selFolderIds.toList()) {
      try {
        await api.moveFolder(id, parentId: target.folderId);
      } catch (_) {/* best effort */}
    }
    onSelectionMutated();
    exitSelection();
    messenger.showSnackBar(SnackBar(content: Text('Moved $n to ${target.label}')));
  }

  Future<void> _copy() async {
    final ids = selFileIds.toList();
    if (ids.isEmpty) return;
    final messenger = ScaffoldMessenger.of(context);
    final api = ref.read(apiClientProvider);
    var ok = 0;
    var full = false;
    for (final id in ids) {
      try {
        await api.copyFile(id);
        ok++;
      } catch (e) {
        if (e is DioException && e.response?.statusCode == 413) full = true;
      }
    }
    onSelectionMutated();
    exitSelection();
    messenger.showSnackBar(SnackBar(
      content: Text(full ? 'Not enough storage to copy some files' : 'Copied $ok file${ok == 1 ? '' : 's'}'),
    ));
  }

  Future<void> _star(List<FileItem> files) async {
    final sel = _selFiles(files);
    if (sel.isEmpty) return;
    final messenger = ScaffoldMessenger.of(context);
    final api = ref.read(apiClientProvider);
    // If anything is unstarred, star the lot; otherwise unstar.
    final target = sel.any((f) => !f.starred);
    for (final f in sel) {
      try {
        await api.starFile(f.id, target);
      } catch (_) {/* best effort */}
    }
    onSelectionMutated();
    exitSelection();
    messenger.showSnackBar(SnackBar(content: Text('${target ? 'Starred' : 'Unstarred'} ${sel.length}')));
  }

  Future<void> _share(List<FileItem> files) async {
    final sel = _selFiles(files);
    if (sel.isEmpty) return;
    final messenger = ScaffoldMessenger.of(context);
    if (sel.length == 1) {
      await createAndShareLink(ref: ref, file: sel.first, messenger: messenger, context: context);
      exitSelection();
      return;
    }
    final api = ref.read(apiClientProvider);
    final urls = <String>[];
    for (final f in sel) {
      try {
        urls.add(await api.createShare(fileId: f.id));
      } catch (_) {/* best effort */}
    }
    exitSelection();
    if (urls.isEmpty) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not create links')));
      return;
    }
    await Share.share(urls.join('\n'));
  }

  /// Download = fetch each file's bytes and hand them to the OS save/share sheet
  /// (the app has no device-storage writer; this reuses share_plus, no new dep).
  Future<void> _download(List<FileItem> files) async {
    final sel = _selFiles(files);
    if (sel.isEmpty) return;
    final messenger = ScaffoldMessenger.of(context);
    messenger.showSnackBar(SnackBar(content: Text('Preparing ${sel.length} file${sel.length == 1 ? '' : 's'}…')));
    final api = ref.read(apiClientProvider);
    final out = <XFile>[];
    try {
      final headers = await api.authHeaders();
      final dir = await getTemporaryDirectory();
      final dio = Dio();
      for (final f in sel) {
        final res = await dio.get<List<int>>(
          api.fileContentUrl(f.id),
          options: Options(responseType: ResponseType.bytes, headers: headers),
        );
        final path = '${dir.path}/${f.name}';
        await File(path).writeAsBytes(res.data ?? const <int>[]);
        out.add(XFile(path));
      }
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not download')));
      return;
    }
    exitSelection();
    if (out.isNotEmpty) await Share.shareXFiles(out);
  }

  Future<void> _rename(List<FileItem> files, List<Folder> folders) async {
    if (!singleSelection) return;
    final messenger = ScaffoldMessenger.of(context);
    final api = ref.read(apiClientProvider);
    if (selFileIds.length == 1) {
      final f = _fileById(files, selFileIds.first);
      if (f == null) return;
      final newName = await promptRename(context, title: 'Rename', initial: f.name);
      if (newName == null || newName == f.name) return;
      try {
        await api.renameFile(f.id, newName);
        onSelectionMutated();
        exitSelection();
        messenger.showSnackBar(const SnackBar(content: Text('Renamed')));
      } catch (e) {
        messenger.showSnackBar(SnackBar(content: Text(apiErrorMessage(e, fallback: 'Could not rename'))));
      }
    } else {
      final fo = _folderById(folders, selFolderIds.first);
      if (fo == null) return;
      final newName = await promptRename(context, title: 'Rename folder', initial: fo.name);
      if (newName == null || newName == fo.name) return;
      try {
        await api.renameFolder(fo.id, newName);
        onSelectionMutated();
        exitSelection();
        messenger.showSnackBar(const SnackBar(content: Text('Folder renamed')));
      } catch (_) {
        messenger.showSnackBar(const SnackBar(content: Text('Could not rename folder')));
      }
    }
  }

  /// "More" → the existing single-file actions sheet (only when one file is
  /// selected).
  void _more(List<FileItem> files) {
    if (selFileIds.length == 1 && selFolderIds.isEmpty) {
      final f = _fileById(files, selFileIds.first);
      if (f != null) {
        exitSelection();
        showFileActions(context, f);
      }
    }
  }

  /// The selection top bar for this screen. [files]/[folders] are the currently
  /// visible items (used to resolve the selection and to "Select all").
  SelectionToolbar buildSelectionToolbar(List<FileItem> files, List<Folder> folders) {
    final hasFiles = selFileIds.isNotEmpty;
    return SelectionToolbar(
      count: selCount,
      allSelected: selCount > 0 && selFileIds.length == files.length && selFolderIds.length == folders.length,
      canRename: singleSelection,
      canMore: selFileIds.length == 1 && selFolderIds.isEmpty,
      canFileOnly: hasFiles,
      onClose: exitSelection,
      onSelectAll: () => selectAll(files, folders),
      onShare: hasFiles ? () => _share(files) : null,
      onDownload: hasFiles ? () => _download(files) : null,
      onDelete: _delete,
      onMove: _move,
      onCopy: hasFiles ? _copy : null,
      onStar: hasFiles ? () => _star(files) : null,
      onRename: () => _rename(files, folders),
      onMore: () => _more(files),
    );
  }
}

/// Drive-style selection top bar (a [PreferredSizeWidget] so it can replace an
/// AppBar, or sit at the top of a custom-header screen). Primary actions are
/// icons; the rest live in a ⋮ overflow. Rename/More appear only for a single
/// selection.
class SelectionToolbar extends StatelessWidget implements PreferredSizeWidget {
  final int count;
  final bool allSelected;
  final bool canRename;
  final bool canMore;
  final bool canFileOnly;
  final VoidCallback onClose;
  final VoidCallback onSelectAll;
  final VoidCallback? onShare;
  final VoidCallback? onDownload;
  final VoidCallback onDelete;
  final VoidCallback onMove;
  final VoidCallback? onCopy;
  final VoidCallback? onStar;
  final VoidCallback onRename;
  final VoidCallback onMore;

  const SelectionToolbar({
    super.key,
    required this.count,
    required this.allSelected,
    required this.canRename,
    required this.canMore,
    required this.canFileOnly,
    required this.onClose,
    required this.onSelectAll,
    required this.onShare,
    required this.onDownload,
    required this.onDelete,
    required this.onMove,
    required this.onCopy,
    required this.onStar,
    required this.onRename,
    required this.onMore,
  });

  @override
  Size get preferredSize => const Size.fromHeight(56);

  @override
  Widget build(BuildContext context) {
    return Material(
      color: AppColors.surface,
      elevation: 0,
      child: SafeArea(
        bottom: false,
        child: SizedBox(
          height: 56,
          child: Row(
            children: [
              IconButton(
                icon: const Icon(Icons.close_rounded, color: AppColors.textPrimary),
                tooltip: 'Cancel',
                onPressed: onClose,
              ),
              Text('$count selected', style: AppText.title()),
              const Spacer(),
              IconButton(
                icon: Icon(allSelected ? Icons.deselect_rounded : Icons.select_all_rounded, color: AppColors.textSecondary),
                tooltip: allSelected ? 'Clear' : 'Select all',
                onPressed: allSelected ? onClose : onSelectAll,
              ),
              if (onShare != null)
                IconButton(icon: const Icon(Icons.ios_share_rounded, color: AppColors.primary), tooltip: 'Share', onPressed: onShare),
              if (onDownload != null)
                IconButton(icon: const Icon(Icons.download_rounded, color: AppColors.primary), tooltip: 'Download', onPressed: onDownload),
              IconButton(icon: const Icon(Icons.delete_outline_rounded, color: AppColors.danger), tooltip: 'Delete', onPressed: onDelete),
              PopupMenuButton<String>(
                icon: const Icon(Icons.more_vert_rounded, color: AppColors.textSecondary),
                tooltip: 'More',
                color: AppColors.surface,
                onSelected: (v) {
                  switch (v) {
                    case 'move':
                      onMove();
                    case 'copy':
                      onCopy?.call();
                    case 'star':
                      onStar?.call();
                    case 'rename':
                      onRename();
                    case 'more':
                      onMore();
                  }
                },
                itemBuilder: (_) => [
                  _item('move', Icons.drive_file_move_rounded, 'Move'),
                  if (onCopy != null) _item('copy', Icons.content_copy_rounded, 'Make a copy'),
                  if (onStar != null) _item('star', Icons.star_outline_rounded, 'Star / Unstar'),
                  if (canRename) _item('rename', Icons.drive_file_rename_outline_rounded, 'Rename'),
                  if (canMore) _item('more', Icons.tune_rounded, 'File options'),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }

  PopupMenuItem<String> _item(String value, IconData icon, String label) => PopupMenuItem<String>(
        value: value,
        child: Row(
          children: [
            Icon(icon, size: 20, color: AppColors.textSecondary),
            const SizedBox(width: 12),
            Text(label, style: AppText.body()),
          ],
        ),
      );
}
