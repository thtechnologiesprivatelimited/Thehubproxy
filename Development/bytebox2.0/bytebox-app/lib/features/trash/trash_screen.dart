import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/glass.dart';
import '../files/files_providers.dart';

/// The recycle bin: soft-deleted files awaiting restore or permanent deletion.
/// The backend purges anything left here for 30 days.
class TrashScreen extends ConsumerWidget {
  const TrashScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final trash = ref.watch(trashProvider);
    return AuroraScaffold(
      appBar: AppBar(
        title: Text('Recycle Bin', style: AppText.title()),
        actions: [
          trash.maybeWhen(
            data: (bin) => (bin.files.isEmpty && bin.folders.isEmpty)
                ? const SizedBox.shrink()
                : TextButton(
                    onPressed: () => _emptyAll(context, ref, bin.folders),
                    child: Text('Empty', style: AppText.body(color: AppColors.danger).copyWith(fontWeight: FontWeight.w700)),
                  ),
            orElse: () => const SizedBox.shrink(),
          ),
        ],
      ),
      body: trash.when(
        loading: () => const Center(child: CircularProgressIndicator(color: AppColors.primary)),
        error: (e, _) => Center(child: Text('Could not load recycle bin', style: AppText.body(color: AppColors.textSecondary))),
        data: (bin) {
          if (bin.files.isEmpty && bin.folders.isEmpty) return _empty();
          return RefreshIndicator(
            color: AppColors.primary,
            backgroundColor: AppColors.surface,
            onRefresh: () async => ref.invalidate(trashProvider),
            child: ListView(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 40),
              children: [
                Padding(
                  padding: const EdgeInsets.only(bottom: 12, left: 4, right: 4),
                  child: Text('Items here are deleted forever 30 days after deletion.', style: AppText.caption()),
                ),
                for (final fo in bin.folders)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 10),
                    child: _TrashFolderRow(folder: fo),
                  ),
                for (final f in bin.files)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 10),
                    child: _TrashRow(file: f),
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
            Container(
              width: 84,
              height: 84,
              decoration: BoxDecoration(color: AppColors.bannerTint, borderRadius: BorderRadius.circular(26)),
              child: const Icon(Icons.delete_outline_rounded, size: 38, color: AppColors.primary),
            ),
            const SizedBox(height: 18),
            Text('Recycle bin is empty', style: AppText.h2()),
            const SizedBox(height: 6),
            Text('Deleted files show up here for 30 days.', style: AppText.body(color: AppColors.textSecondary)),
          ],
        ),
      );

  Future<void> _emptyAll(BuildContext context, WidgetRef ref, List<Folder> folders) async {
    final messenger = ScaffoldMessenger.of(context);
    final ok = await _confirm(context, title: 'Empty recycle bin?', message: 'Every item will be permanently deleted. This cannot be undone.', confirm: 'Empty');
    if (ok != true) return;
    try {
      final api = ref.read(apiClientProvider);
      final n = await api.emptyTrash();
      for (final fo in folders) {
        try {
          await api.deleteFolderPermanent(fo.id);
        } catch (_) {/* keep going; report best-effort */}
      }
      ref.invalidate(trashProvider);
      ref.invalidate(rootListingProvider);
      final total = n + folders.length;
      messenger.showSnackBar(SnackBar(content: Text('Permanently deleted $total item${total == 1 ? '' : 's'}')));
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not empty recycle bin')));
    }
  }
}

/// One trashed folder: restore the whole subtree, or delete it forever.
class _TrashFolderRow extends ConsumerWidget {
  final Folder folder;
  const _TrashFolderRow({required this.folder});

  Future<void> _restore(BuildContext context, WidgetRef ref) async {
    final messenger = ScaffoldMessenger.of(context);
    try {
      await ref.read(apiClientProvider).restoreFolder(folder.id);
      ref.invalidate(trashProvider);
      ref.invalidate(rootListingProvider);
      messenger.showSnackBar(const SnackBar(content: Text('Folder restored')));
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not restore')));
    }
  }

  Future<void> _deleteForever(BuildContext context, WidgetRef ref) async {
    final messenger = ScaffoldMessenger.of(context);
    final ok = await _confirm(context, title: 'Delete folder forever?', message: '"${folder.name}" and everything inside it will be permanently deleted.', confirm: 'Delete');
    if (ok != true) return;
    try {
      await ref.read(apiClientProvider).deleteFolderPermanent(folder.id);
      ref.invalidate(trashProvider);
      messenger.showSnackBar(const SnackBar(content: Text('Deleted forever')));
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not delete')));
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return SolidCard(
      padding: const EdgeInsets.fromLTRB(12, 10, 4, 10),
      child: Row(
        children: [
          const AuroraIconTile(icon: Icons.folder_rounded),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(folder.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.title()),
                const SizedBox(height: 2),
                Text('Folder', style: AppText.caption(color: AppColors.textSecondary)),
              ],
            ),
          ),
          IconButton(
            tooltip: 'Restore',
            onPressed: () => _restore(context, ref),
            icon: const Icon(Icons.restore_rounded, color: AppColors.primary, size: 22),
          ),
          IconButton(
            tooltip: 'Delete forever',
            onPressed: () => _deleteForever(context, ref),
            icon: const Icon(Icons.delete_forever_rounded, color: AppColors.danger, size: 22),
          ),
        ],
      ),
    );
  }
}

class _TrashRow extends ConsumerWidget {
  final FileItem file;
  const _TrashRow({required this.file});

  Future<void> _restore(BuildContext context, WidgetRef ref) async {
    final messenger = ScaffoldMessenger.of(context);
    try {
      await ref.read(apiClientProvider).restoreFile(file.id);
      ref.invalidate(trashProvider);
      ref.invalidate(rootListingProvider);
      ref.invalidate(recentProvider);
      messenger.showSnackBar(const SnackBar(content: Text('Restored')));
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not restore')));
    }
  }

  Future<void> _deleteForever(BuildContext context, WidgetRef ref) async {
    final messenger = ScaffoldMessenger.of(context);
    final ok = await _confirm(context, title: 'Delete forever?', message: '"${file.name}" will be permanently deleted.', confirm: 'Delete');
    if (ok != true) return;
    try {
      await ref.read(apiClientProvider).deleteForever(file.id);
      ref.invalidate(trashProvider);
      messenger.showSnackBar(const SnackBar(content: Text('Deleted forever')));
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not delete')));
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return SolidCard(
      padding: const EdgeInsets.fromLTRB(12, 10, 4, 10),
      child: Row(
        children: [
          AuroraIconTile(icon: _icon(file.kind)),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(file.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.title()),
                const SizedBox(height: 2),
                Text(formatBytes(file.sizeBytes), style: AppText.tabular(AppText.caption())),
              ],
            ),
          ),
          IconButton(
            tooltip: 'Restore',
            onPressed: () => _restore(context, ref),
            icon: const Icon(Icons.restore_rounded, color: AppColors.primary, size: 22),
          ),
          IconButton(
            tooltip: 'Delete forever',
            onPressed: () => _deleteForever(context, ref),
            icon: const Icon(Icons.delete_forever_rounded, color: AppColors.danger, size: 22),
          ),
        ],
      ),
    );
  }
}

IconData _icon(FileKind kind) {
  switch (kind) {
    case FileKind.video:
      return Icons.play_arrow_rounded;
    case FileKind.image:
      return Icons.image_rounded;
    case FileKind.audio:
      return Icons.music_note_rounded;
    case FileKind.doc:
      return Icons.description_rounded;
    case FileKind.archive:
      return Icons.folder_zip_rounded;
    case FileKind.app:
      return Icons.android_rounded;
    case FileKind.other:
      return Icons.insert_drive_file_rounded;
  }
}

Future<bool?> _confirm(BuildContext context, {required String title, required String message, required String confirm}) {
  return showDialog<bool>(
    context: context,
    builder: (ctx) => AlertDialog(
      backgroundColor: AppColors.surface,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.card)),
      title: Text(title, style: AppText.title()),
      content: Text(message, style: AppText.body(color: AppColors.textSecondary)),
      actions: [
        TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text('Cancel', style: AppText.body(color: AppColors.textSecondary))),
        TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text(confirm, style: AppText.body(color: AppColors.danger).copyWith(fontWeight: FontWeight.w700))),
      ],
    ),
  );
}
