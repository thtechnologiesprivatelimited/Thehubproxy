import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/file_tiles.dart';
import '../upload/upload_sheet.dart';
import 'file_actions.dart';
import 'file_ops_ui.dart';
import 'file_selection.dart';

class FolderScreen extends ConsumerStatefulWidget {
  final String folderId;
  final String title;
  const FolderScreen({super.key, required this.folderId, required this.title});

  @override
  ConsumerState<FolderScreen> createState() => _FolderScreenState();
}

class _FolderScreenState extends ConsumerState<FolderScreen> with FileSelectionMixin {
  late Future<Listing> _future = _load();
  List<FileItem> _files = const [];
  List<Folder> _folders = const [];

  Future<Listing> _load() {
    final f = ref.read(apiClientProvider).browse(folderId: widget.folderId);
    f.then((l) {
      if (mounted) {
        setState(() {
          _files = l.files;
          _folders = l.folders;
        });
      }
    }).catchError((_) {});
    return f;
  }

  void _refresh() => setState(() => _future = _load());

  @override
  void onSelectionMutated() {
    super.onSelectionMutated();
    _refresh();
  }

  @override
  Widget build(BuildContext context) {
    return AuroraScaffold(
      appBar: selectionMode
          ? buildSelectionToolbar(_files, _folders)
          : AppBar(
        title: Text(widget.title, style: AppText.h2()),
        actions: [
          IconButton(
            tooltip: 'Upload here',
            icon: const Icon(Icons.upload_rounded, color: AppColors.primary),
            onPressed: () async {
              // Files picked here land in THIS folder (folderId threaded through).
              await showUploadSheet(context, ref, folderId: widget.folderId);
              if (mounted) _refresh();
            },
          ),
          IconButton(
            tooltip: 'New folder',
            icon: const Icon(Icons.create_new_folder_outlined, color: AppColors.primary),
            onPressed: () => createFolderFlow(context, ref, parentId: widget.folderId, onChanged: _refresh),
          ),
        ],
      ),
      body: FutureBuilder<Listing>(
        future: _future,
        builder: (context, snap) {
          if (snap.connectionState == ConnectionState.waiting) {
            return const Center(child: CircularProgressIndicator(color: AppColors.accentCyan));
          }
          if (snap.hasError || !snap.hasData) {
            return Center(child: Text('Could not load folder', style: AppText.body(color: AppColors.textSecondary)));
          }
          final data = snap.data!;
          if (data.folders.isEmpty && data.files.isEmpty) {
            return Center(child: Text('This folder is empty', style: AppText.body(color: AppColors.textSecondary)));
          }
          return RefreshIndicator(
            color: AppColors.accentCyan,
            backgroundColor: AppColors.surfaceElevated,
            onRefresh: () async => _refresh(),
            child: ListView(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 120),
              children: [
                for (final f in data.folders)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 10),
                    child: FolderRow(
                      folder: f,
                      selectionMode: selectionMode,
                      selected: isFolderSelected(f.id),
                      onTap: selectionMode
                          ? () => toggleFolder(f.id)
                          : () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => FolderScreen(folderId: f.id, title: f.name))),
                      onMore: selectionMode ? null : () => showFolderActions(context, ref, f, onChanged: _refresh),
                      onLongPress: () => selectionMode ? toggleFolder(f.id) : startSelectFolder(f.id),
                    ),
                  ),
                for (final file in data.files)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 10),
                    child: FileRow(
                      file: file,
                      selectionMode: selectionMode,
                      selected: isFileSelected(file.id),
                      onTap: selectionMode ? () => toggleFile(file.id) : () => openFile(context, ref, file),
                      onMore: selectionMode ? null : () => showFileActions(context, file),
                      onLongPress: () => selectionMode ? toggleFile(file.id) : startSelectFile(file.id),
                    ),
                  ),
              ],
            ),
          );
        },
      ),
    );
  }
}
