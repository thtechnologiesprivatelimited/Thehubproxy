import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/file_tiles.dart';
import 'file_actions.dart';
import 'file_selection.dart';

/// A simple, single-scope file list (e.g. Recent or Starred) backed by one
/// [FutureProvider]. Reuses [FileRow] + [openFile] / [showFileActions] and the
/// shared [FileSelectionMixin] so long-press enters Drive-style multi-select.
class ScopedFilesScreen extends ConsumerStatefulWidget {
  final String title;
  final FutureProvider<List<FileItem>> provider;
  final IconData emptyIcon;
  final String emptyText;
  final String emptySubtext;

  const ScopedFilesScreen({
    super.key,
    required this.title,
    required this.provider,
    required this.emptyIcon,
    required this.emptyText,
    required this.emptySubtext,
  });

  @override
  ConsumerState<ScopedFilesScreen> createState() => _ScopedFilesScreenState();
}

class _ScopedFilesScreenState extends ConsumerState<ScopedFilesScreen>
    with FileSelectionMixin {
  @override
  void onSelectionMutated() {
    super.onSelectionMutated();
    ref.invalidate(widget.provider);
  }

  @override
  Widget build(BuildContext context) {
    final files = ref.watch(widget.provider);
    final items = files.asData?.value ?? const <FileItem>[];
    return AuroraScaffold(
      appBar: selectionMode
          ? buildSelectionToolbar(items, const [])
          : AppBar(title: Text(widget.title, style: AppText.title())),
      body: files.when(
        loading: () => const Center(child: CircularProgressIndicator(color: AppColors.primary)),
        error: (e, _) => Center(child: Text('Could not load ${widget.title}', style: AppText.body(color: AppColors.textSecondary))),
        data: (items) {
          if (items.isEmpty) return _empty();
          return RefreshIndicator(
            color: AppColors.primary,
            backgroundColor: AppColors.surface,
            onRefresh: () async => ref.invalidate(widget.provider),
            child: ListView(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 40),
              children: [
                for (var i = 0; i < items.length; i++)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 6),
                    child: FileRow(
                      file: items[i],
                      glass: i < 3,
                      selectionMode: selectionMode,
                      selected: isFileSelected(items[i].id),
                      onTap: selectionMode ? () => toggleFile(items[i].id) : () => openFile(context, ref, items[i]),
                      onMore: selectionMode ? null : () => showFileActions(context, items[i]),
                      onLongPress: () => selectionMode ? toggleFile(items[i].id) : startSelectFile(items[i].id),
                    ),
                  ),
              ],
            ),
          );
        },
      ),
    );
  }

  Widget _empty() => Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(widget.emptyIcon, size: 44, color: AppColors.textTertiary),
            const SizedBox(height: 10),
            Text(widget.emptyText, style: AppText.title()),
            const SizedBox(height: 2),
            Text(widget.emptySubtext, style: AppText.caption(color: AppColors.textSecondary)),
          ],
        ),
      );
}
