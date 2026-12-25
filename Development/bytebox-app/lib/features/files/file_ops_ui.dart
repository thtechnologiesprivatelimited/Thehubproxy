import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:share_plus/share_plus.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/buttons.dart';
import '../../widgets/glass.dart';
import 'files_providers.dart';

/// Creates a folder under [parentId] (root when null) after prompting for a
/// name, then refreshes the root listing and calls [onChanged] (for screens with
/// a local listing, e.g. FolderScreen).
Future<void> createFolderFlow(BuildContext context, WidgetRef ref, {String? parentId, VoidCallback? onChanged}) async {
  final messenger = ScaffoldMessenger.of(context);
  final api = ref.read(apiClientProvider);
  final name = await promptRename(context, title: 'New folder', initial: 'New Folder');
  if (name == null) return;
  try {
    await api.createFolder(name, parentId: parentId);
    ref.invalidate(rootListingProvider);
    onChanged?.call();
    messenger.showSnackBar(const SnackBar(content: Text('Folder created')));
  } catch (e) {
    // Surfaces the server's "A folder with this name already exists." on a 409.
    messenger.showSnackBar(SnackBar(content: Text(apiErrorMessage(e, fallback: 'Could not create folder'))));
  }
}

/// Prompts for a new name (files or folders). Returns the trimmed name, or null
/// if cancelled/empty. The basename (before the extension) is pre-selected for a
/// quick rename.
Future<String?> promptRename(BuildContext context, {required String title, required String initial, String? hint}) async {
  final controller = TextEditingController(text: initial);
  final dot = initial.lastIndexOf('.');
  controller.selection = TextSelection(baseOffset: 0, extentOffset: dot > 0 ? dot : initial.length);
  final result = await showDialog<String>(
    context: context,
    builder: (ctx) => AlertDialog(
      backgroundColor: AppColors.surface,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.card)),
      title: Text(title, style: AppText.title()),
      content: TextField(
        controller: controller,
        autofocus: true,
        style: AppText.body(),
        cursorColor: AppColors.primary,
        decoration: InputDecoration(
          hintText: hint ?? 'Name',
          hintStyle: AppText.body(color: AppColors.textTertiary),
          focusedBorder: const UnderlineInputBorder(borderSide: BorderSide(color: AppColors.primary)),
        ),
        onSubmitted: (v) => Navigator.pop(ctx, v.trim()),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(ctx),
          child: Text('Cancel', style: AppText.body(color: AppColors.textSecondary)),
        ),
        TextButton(
          onPressed: () => Navigator.pop(ctx, controller.text.trim()),
          child: Text('Save', style: AppText.body(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700)),
        ),
      ],
    ),
  );
  if (result == null || result.isEmpty) return null;
  return result;
}

/// A move destination. A null [folderId] means the account root.
class MoveTarget {
  final String? folderId;
  final String label;
  const MoveTarget(this.folderId, this.label);
}

/// A navigable folder picker. Returns the chosen destination, or null if
/// cancelled. [excludeId] hides a folder so it can't be a move target for
/// itself.
Future<MoveTarget?> pickDestinationFolder(BuildContext context, WidgetRef ref, {String? excludeId}) {
  return showModalBottomSheet<MoveTarget>(
    context: context,
    isScrollControlled: true,
    backgroundColor: Colors.transparent,
    builder: (_) => _FolderPicker(excludeId: excludeId),
  );
}

class _FolderPicker extends ConsumerStatefulWidget {
  final String? excludeId;
  const _FolderPicker({this.excludeId});
  @override
  ConsumerState<_FolderPicker> createState() => _FolderPickerState();
}

class _FolderPickerState extends ConsumerState<_FolderPicker> {
  final List<MoveTarget> _stack = [const MoveTarget(null, 'My ByteBox')];
  late Future<Listing> _future;

  MoveTarget get _current => _stack.last;

  @override
  void initState() {
    super.initState();
    _load();
  }

  void _load() => _future = ref.read(apiClientProvider).browse(folderId: _current.folderId);

  void _enter(Folder f) => setState(() {
        _stack.add(MoveTarget(f.id, f.name));
        _load();
      });

  void _up() {
    if (_stack.length <= 1) return;
    setState(() {
      _stack.removeLast();
      _load();
    });
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.of(context).viewInsets.bottom),
      child: Container(
        height: MediaQuery.of(context).size.height * 0.62,
        decoration: const BoxDecoration(
          color: AppColors.surface,
          borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadii.sheet)),
        ),
        padding: const EdgeInsets.fromLTRB(16, 10, 16, 16),
        child: Column(
          children: [
            Container(
              width: 40,
              height: 4,
              margin: const EdgeInsets.only(bottom: 12),
              decoration: BoxDecoration(color: AppColors.borderSubtle, borderRadius: BorderRadius.circular(2)),
            ),
            Row(
              children: [
                if (_stack.length > 1)
                  IconButton(onPressed: _up, icon: const Icon(Icons.arrow_back_rounded, color: AppColors.textPrimary))
                else
                  const SizedBox(width: 8),
                Expanded(
                  child: Text('Move to ${_current.label}', maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.title()),
                ),
              ],
            ),
            const SizedBox(height: 8),
            Expanded(
              child: FutureBuilder<Listing>(
                future: _future,
                builder: (context, snap) {
                  if (snap.connectionState == ConnectionState.waiting) {
                    return const Center(child: CircularProgressIndicator(color: AppColors.primary));
                  }
                  final folders =
                      (snap.data?.folders ?? const <Folder>[]).where((f) => f.id != widget.excludeId).toList();
                  if (folders.isEmpty) {
                    return Center(child: Text('No subfolders here', style: AppText.caption()));
                  }
                  return ListView.separated(
                    itemCount: folders.length,
                    separatorBuilder: (_, _) => const SizedBox(height: 8),
                    itemBuilder: (_, i) {
                      final f = folders[i];
                      return SolidCard(
                        onTap: () => _enter(f),
                        padding: const EdgeInsets.all(12),
                        child: Row(children: [
                          const AuroraIconTile(icon: Icons.folder_rounded),
                          const SizedBox(width: 12),
                          Expanded(child: Text(f.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.title())),
                          const Icon(Icons.chevron_right_rounded, color: AppColors.textTertiary),
                        ]),
                      );
                    },
                  );
                },
              ),
            ),
            const SizedBox(height: 12),
            SizedBox(
              width: double.infinity,
              child: GradientButton(
                label: 'Move here',
                icon: Icons.drive_file_move_rounded,
                onPressed: () => Navigator.pop(context, _current),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// Folder actions sheet: rename, move, or delete (recycles the whole subtree).
/// [onChanged] lets a screen with a local listing (FolderScreen) refresh; the
/// root provider is always invalidated for the main file browser.
Future<void> showFolderActions(BuildContext context, WidgetRef ref, Folder folder, {VoidCallback? onChanged}) {
  return showModalBottomSheet(
    context: context,
    backgroundColor: Colors.transparent,
    builder: (_) => _FolderActions(folder: folder, onChanged: onChanged),
  );
}

class _FolderActions extends ConsumerWidget {
  final Folder folder;
  final VoidCallback? onChanged;
  const _FolderActions({required this.folder, this.onChanged});

  // Takes a [ProviderContainer], not the sheet's [WidgetRef]: this runs after
  // the sheet has popped, so its own ref is disposed and `ref.invalidate` would
  // throw — which used to show a bogus "Could not …" toast on a successful op.
  void _done(ProviderContainer c) {
    c.invalidate(rootListingProvider);
    onChanged?.call();
  }

  Future<void> _share(BuildContext context, WidgetRef ref) async {
    final messenger = ScaffoldMessenger.of(context);
    final api = ref.read(apiClientProvider);
    Navigator.pop(context);
    try {
      final url = await api.createShare(folderId: folder.id);
      await Clipboard.setData(ClipboardData(text: url));
      await Share.share(url, subject: 'ByteBox: ${folder.name}');
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not create share link')));
    }
  }

  Future<void> _rename(BuildContext context, WidgetRef ref) async {
    final messenger = ScaffoldMessenger.of(context);
    final api = ref.read(apiClientProvider);
    final container = ProviderScope.containerOf(context, listen: false);
    final name = await promptRename(context, title: 'Rename folder', initial: folder.name);
    if (name == null || name == folder.name) return;
    if (context.mounted) Navigator.pop(context);
    try {
      await api.renameFolder(folder.id, name);
      _done(container);
      messenger.showSnackBar(const SnackBar(content: Text('Folder renamed')));
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not rename folder')));
    }
  }

  Future<void> _move(BuildContext context, WidgetRef ref) async {
    final messenger = ScaffoldMessenger.of(context);
    final api = ref.read(apiClientProvider);
    final container = ProviderScope.containerOf(context, listen: false);
    final target = await pickDestinationFolder(context, ref, excludeId: folder.id);
    if (target == null) return;
    if (context.mounted) Navigator.pop(context);
    try {
      await api.moveFolder(folder.id, parentId: target.folderId);
      _done(container);
      messenger.showSnackBar(SnackBar(content: Text('Moved to ${target.label}')));
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not move folder')));
    }
  }

  Future<void> _delete(BuildContext context, WidgetRef ref) async {
    final messenger = ScaffoldMessenger.of(context);
    final api = ref.read(apiClientProvider);
    final container = ProviderScope.containerOf(context, listen: false);
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: AppColors.surface,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.card)),
        title: Text('Delete folder?', style: AppText.title()),
        content: Text('"${folder.name}" and everything inside moves to the recycle bin.', style: AppText.body(color: AppColors.textSecondary)),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text('Cancel', style: AppText.body(color: AppColors.textSecondary))),
          TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text('Delete', style: AppText.body(color: AppColors.danger).copyWith(fontWeight: FontWeight.w700))),
        ],
      ),
    );
    if (ok != true) return;
    if (context.mounted) Navigator.pop(context);
    try {
      await api.deleteFolder(folder.id);
      container.invalidate(trashProvider);
      _done(container);
      messenger.showSnackBar(const SnackBar(content: Text('Folder moved to recycle bin')));
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not delete folder')));
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.of(context).viewPadding.bottom + 12, left: 12, right: 12),
      child: GlassCard(
        strong: true,
        radius: AppRadii.sheet,
        padding: const EdgeInsets.fromLTRB(12, 10, 12, 8),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(width: 40, height: 4, margin: const EdgeInsets.only(bottom: 10), decoration: BoxDecoration(color: AppColors.borderSubtle, borderRadius: BorderRadius.circular(2))),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 8),
              child: Row(children: [
                const AuroraIconTile(icon: Icons.folder_rounded),
                const SizedBox(width: 12),
                Expanded(child: Text(folder.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.title())),
              ]),
            ),
            _row(Icons.ios_share_rounded, 'Share link', () => _share(context, ref)),
            _row(Icons.drive_file_rename_outline_rounded, 'Rename', () => _rename(context, ref)),
            _row(Icons.drive_file_move_rounded, 'Move', () => _move(context, ref)),
            _row(Icons.delete_outline_rounded, 'Delete', () => _delete(context, ref), danger: true),
          ],
        ),
      ),
    );
  }

  Widget _row(IconData icon, String label, VoidCallback onTap, {bool danger = false}) {
    return ListTile(
      onTap: onTap,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      leading: Icon(icon, color: danger ? AppColors.danger : AppColors.primary),
      title: Text(label, style: AppText.body(color: danger ? AppColors.danger : AppColors.textPrimary)),
    );
  }
}
