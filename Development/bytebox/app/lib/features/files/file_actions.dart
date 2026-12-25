import 'dart:io';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:open_filex/open_filex.dart';
import 'package:path_provider/path_provider.dart';

import '../../core/api_client.dart';
import '../../widgets/confirm_delete.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/glass.dart';
import '../audio/audio_player_screen.dart';
import '../chat/share_sheet.dart';
import '../download/save_to_device.dart';
import '../player/video_player_screen.dart';
import '../share/share_link.dart';
import 'archive_viewer_screen.dart';
import 'file_ops_ui.dart';
import 'files_providers.dart';

/// Opens a file the right way for its kind, or shows the actions sheet.
void openFile(BuildContext context, WidgetRef ref, FileItem file) {
  // Opening a file is navigation: the tap goes to the file, never to an ad.
  // Every open site used to front an interstitial (a forced one for video,
  // bypassing the min-gap) — AdMob flagged that as an ad standing in for a
  // navigation/streaming action. Ads on this path now live only on the player's
  // mid-roll and the opt-in download gate.
  if (file.isVideo) {
    Navigator.of(context).push(MaterialPageRoute(builder: (_) => VideoPlayerScreen(file: file)));
  } else if (file.isImage) {
    Navigator.of(context).push(MaterialPageRoute(builder: (_) => _ImageViewer(file: file)));
  } else if (file.kind == FileKind.audio) {
    Navigator.of(context).push(MaterialPageRoute(builder: (_) => AudioPlayerScreen(file: file)));
  } else {
    // Docs / archives / apps / other → open with the device's default app
    // (PDF viewer, Office, etc.). The ⋮ button still opens the actions sheet.
    // (In-app APK install was removed for the Play release — .apk now just
    // downloads and hands off / falls back to Save & Share.)
    openDocument(context, ref, file);
  }
}

/// Opens a document (or any non-media file) with the device's default app:
/// fetches the bytes into a private cache file (re-used on re-open), then hands
/// off to OpenFilex. Shows a brief "Opening…" dialog while it downloads, and
/// falls back to the actions sheet if nothing on the device can open the type.
Future<void> openDocument(BuildContext context, WidgetRef ref, FileItem file) async {
  final messenger = ScaffoldMessenger.of(context);
  final api = ref.read(apiClientProvider);
  // No ad here either — this is the doc/archive open path (see [openFile]).
  final dir = await getTemporaryDirectory();
  final safeName = file.name.replaceAll(RegExp(r'[\\/:*?"<>|]'), '_');
  final path = '${dir.path}/bytebox_open/${file.id}_$safeName';
  final out = File(path);

  // Re-use a prior open of the same file (id + exact size) so it's instant.
  var cached = false;
  try {
    cached = await out.exists() && file.sizeBytes > 0 && await out.length() == file.sizeBytes;
  } catch (_) {/* treat as not cached */}

  if (!cached) {
    if (!context.mounted) return;
    final nav = Navigator.of(context, rootNavigator: true);
    showDialog(context: context, barrierDismissible: false, builder: (_) => const _OpeningDialog());
    try {
      await out.parent.create(recursive: true);
      await api.downloadToFile(file.id, path);
      nav.pop();
    } catch (_) {
      nav.pop();
      messenger.showSnackBar(const SnackBar(content: Text('Couldn\'t open this file — check your connection')));
      return;
    }
  }

  // Archives we can parse open in the in-app browser — many devices have no
  // zip handler at all, so OS handoff would dead-end at "No app can open".
  if (ArchiveViewerScreen.canBrowse(file.name)) {
    if (context.mounted) {
      await Navigator.of(context).push(MaterialPageRoute(
        builder: (_) => ArchiveViewerScreen(path: path, name: file.name),
      ));
    }
    return;
  }

  final mime = guessMime(file.name);
  final res = await OpenFilex.open(path, type: mime == 'application/octet-stream' ? null : mime);
  if (res.type != ResultType.done && context.mounted) {
    // No handler for this type → let the user Save/Share it instead.
    messenger.showSnackBar(const SnackBar(content: Text('No app on your device can open this file')));
    showFileActions(context, file);
  }
}

class _OpeningDialog extends StatelessWidget {
  const _OpeningDialog();
  @override
  Widget build(BuildContext context) {
    return Dialog(
      backgroundColor: AppColors.surface,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.card)),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 22),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.5, color: AppColors.primary)),
            const SizedBox(width: 18),
            Text('Opening…', style: AppText.body()),
          ],
        ),
      ),
    );
  }
}

/// Invalidates every listing a mutation could touch.
///
/// Takes a [ProviderContainer] rather than a [WidgetRef] on purpose: these
/// helpers run AFTER the actions sheet has popped itself, so its own ref is
/// already disposed and `ref.invalidate` would throw — which used to surface a
/// bogus "Could not …" toast even though the operation had succeeded. The
/// container is the app-level one and outlives the sheet.
void _refreshFiles(ProviderContainer c) {
  c.invalidate(rootListingProvider);
  c.invalidate(recentProvider);
  c.invalidate(starredProvider);
}

class _ImageViewer extends ConsumerStatefulWidget {
  final FileItem file;
  const _ImageViewer({required this.file});

  @override
  ConsumerState<_ImageViewer> createState() => _ImageViewerState();
}

class _ImageViewerState extends ConsumerState<_ImageViewer> {
  late final ApiClient _api = ref.read(apiClientProvider);
  late final Future<Map<String, String>> _headers = _api.authHeaders();
  final _viewer = TransformationController();
  int _quarterTurns = 0;

  @override
  void dispose() {
    _viewer.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.videoBlack,
      extendBodyBehindAppBar: true,
      appBar: AppBar(
        // A dark scrim (not the theme's translucent default) so the title, back
        // arrow and actions stay readable over any image — light or dark. Light
        // status-bar icons match. Follows the Material image-viewer scrim pattern.
        backgroundColor: Colors.black.withValues(alpha: 0.55),
        foregroundColor: Colors.white,
        elevation: 0,
        scrolledUnderElevation: 0,
        surfaceTintColor: Colors.transparent,
        iconTheme: const IconThemeData(color: Colors.white),
        systemOverlayStyle: SystemUiOverlayStyle.light,
        title: Text(widget.file.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.title(color: Colors.white)),
        actions: [
          IconButton(
            tooltip: 'Rotate',
            icon: const Icon(Icons.rotate_90_degrees_cw_rounded, color: Colors.white),
            onPressed: () => setState(() => _quarterTurns = (_quarterTurns + 1) % 4),
          ),
          IconButton(
            tooltip: 'Reset',
            icon: const Icon(Icons.fit_screen_rounded, color: Colors.white),
            onPressed: () => setState(() {
              _quarterTurns = 0;
              _viewer.value = Matrix4.identity();
            }),
          ),
          IconButton(
            tooltip: 'Save to device',
            icon: const Icon(Icons.download_rounded, color: Colors.white),
            onPressed: () => saveFileToDevice(context, ref, widget.file),
          ),
          IconButton(
            tooltip: 'Share link',
            icon: const Icon(Icons.ios_share_rounded, color: Colors.white),
            onPressed: () => createAndShareLink(
              ref: ref,
              file: widget.file,
              messenger: ScaffoldMessenger.of(context),
              context: context,
              origin: shareOriginFrom(context),
            ),
          ),
        ],
      ),
      body: FutureBuilder<Map<String, String>>(
        future: _headers,
        builder: (context, snap) {
          if (!snap.hasData) return Center(child: CircularProgressIndicator(color: AppColors.accentCyan));
          return Center(
            child: InteractiveViewer(
              transformationController: _viewer,
              minScale: 1,
              maxScale: 5,
              child: RotatedBox(
                quarterTurns: _quarterTurns,
                child: CachedNetworkImage(
                  imageUrl: _api.fileContentUrl(widget.file.id),
                  httpHeaders: snap.data,
                  fit: BoxFit.contain,
                  placeholder: (_, _) => CircularProgressIndicator(color: AppColors.accentCyan),
                  errorWidget: (_, _, _) => Text('Could not load image', style: AppText.body(color: AppColors.textSecondary)),
                ),
              ),
            ),
          );
        },
      ),
    );
  }
}

Future<void> showFileActions(BuildContext context, FileItem file) {
  return showModalBottomSheet(
    context: context,
    backgroundColor: Colors.transparent,
    builder: (_) => _ActionsSheet(file: file),
  );
}

/// ConsumerWidget so it owns its own ref (never capture a parent's WidgetRef).
class _ActionsSheet extends ConsumerWidget {
  final FileItem file;
  const _ActionsSheet({required this.file});

  Future<void> _share(BuildContext context, WidgetRef ref) async {
    final messenger = ScaffoldMessenger.of(context);
    final origin = shareOriginFrom(context);
    // Show the secure-link options + create the link WHILE the actions sheet is
    // still mounted, so showModalBottomSheet has a real Navigator context. (The
    // old code popped first and anchored on messenger.context, which sits above
    // the Navigator — the options sheet then silently failed to open, so tapping
    // "Share link" did nothing.) Dismiss the actions sheet afterwards.
    await createAndShareLink(
      ref: ref,
      file: file,
      messenger: messenger,
      context: context,
      origin: origin,
    );
    if (context.mounted) Navigator.pop(context);
  }

  /// Sends the file itself (original format) into ByteBox chats/channels via the
  /// multi-select share sheet — no link created. Shown while the actions sheet is
  /// still mounted (so showModalBottomSheet has a live Navigator), then the
  /// actions sheet is dismissed — mirrors [_share].
  Future<void> _sendToChat(BuildContext context) async {
    await showShareSheet(context, fileId: file.id, fileName: file.name);
    if (context.mounted) Navigator.pop(context);
  }

  Future<void> _rename(BuildContext context, WidgetRef ref) async {
    final messenger = ScaffoldMessenger.of(context);
    final api = ref.read(apiClientProvider);
    final container = ProviderScope.containerOf(context, listen: false);
    final newName = await promptRename(context, title: 'Rename', initial: file.name);
    if (newName == null || newName == file.name) return;
    if (context.mounted) Navigator.pop(context);
    try {
      await api.renameFile(file.id, newName);
      _refreshFiles(container);
      messenger.showSnackBar(const SnackBar(content: Text('Renamed')));
    } catch (e) {
      // Surfaces the server's "A file with this name already exists…" message.
      messenger.showSnackBar(SnackBar(content: Text(apiErrorMessage(e, fallback: 'Could not rename'))));
    }
  }

  Future<void> _move(BuildContext context, WidgetRef ref) async {
    final messenger = ScaffoldMessenger.of(context);
    final api = ref.read(apiClientProvider);
    final container = ProviderScope.containerOf(context, listen: false);
    final target = await pickDestinationFolder(context, ref);
    if (target == null) return;
    if (context.mounted) Navigator.pop(context);
    try {
      await api.moveFile(file.id, folderId: target.folderId);
      _refreshFiles(container);
      messenger.showSnackBar(SnackBar(content: Text('Moved to ${target.label}')));
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not move')));
    }
  }

  Future<void> _copy(BuildContext context, WidgetRef ref) async {
    final messenger = ScaffoldMessenger.of(context);
    final api = ref.read(apiClientProvider);
    final container = ProviderScope.containerOf(context, listen: false);
    Navigator.pop(context);
    try {
      await api.copyFile(file.id);
      _refreshFiles(container);
      messenger.showSnackBar(const SnackBar(content: Text('Copy created')));
    } catch (e) {
      final full = e is DioException && e.response?.statusCode == 413;
      messenger.showSnackBar(SnackBar(content: Text(full ? 'Not enough storage to copy' : 'Could not copy')));
    }
  }

  Future<void> _delete(BuildContext context, WidgetRef ref) async {
    final messenger = ScaffoldMessenger.of(context);
    final api = ref.read(apiClientProvider);
    final container = ProviderScope.containerOf(context, listen: false);
    // Deleting ONE file used to skip the confirmation that deleting several
    // already had. The single case is the easy one to hit by accident.
    final ok = await confirmDelete(
      context,
      title: 'Delete file?',
      message: '"${file.name}" will be moved to the recycle bin.',
      warning: 'Items in the recycle bin are removed permanently after 30 days.',
    );
    if (!ok || !context.mounted) return;
    Navigator.pop(context);
    try {
      await api.deleteFile(file.id);
      _refreshFiles(container);
      container.invalidate(trashProvider);
      messenger.showSnackBar(const SnackBar(content: Text('Moved to recycle bin')));
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not delete file')));
    }
  }

  Future<void> _star(BuildContext context, WidgetRef ref) async {
    final messenger = ScaffoldMessenger.of(context);
    final api = ref.read(apiClientProvider);
    final container = ProviderScope.containerOf(context, listen: false);
    Navigator.pop(context);
    try {
      await api.starFile(file.id, !file.starred);
      _refreshFiles(container);
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not update file')));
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
                AuroraIconTile(icon: _kindIcon(file.kind)),
                const SizedBox(width: 12),
                Expanded(child: Text(file.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.title())),
              ]),
            ),
            _action(Icons.download_rounded, 'Save to device', () {
              saveFileToDevice(context, ref, file);
              Navigator.pop(context);
            }),
            _action(Icons.ios_share_rounded, 'Share link', () => _share(context, ref)),
            _action(Icons.send_rounded, 'Send to Chat', () => _sendToChat(context)),
            _action(Icons.drive_file_rename_outline_rounded, 'Rename', () => _rename(context, ref)),
            _action(Icons.drive_file_move_rounded, 'Move', () => _move(context, ref)),
            _action(Icons.content_copy_rounded, 'Make a copy', () => _copy(context, ref)),
            _action(file.starred ? Icons.star_rounded : Icons.star_outline_rounded, file.starred ? 'Unstar' : 'Star', () => _star(context, ref)),
            _action(Icons.delete_outline_rounded, 'Delete', () => _delete(context, ref), danger: true),
          ],
        ),
      ),
    );
  }

  Widget _action(IconData icon, String label, VoidCallback onTap, {bool danger = false}) {
    return ListTile(
      onTap: onTap,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      leading: Icon(icon, color: danger ? AppColors.danger : AppColors.accentCyan),
      title: Text(label, style: AppText.body(color: danger ? AppColors.danger : AppColors.textPrimary)),
    );
  }
}

IconData _kindIcon(FileKind kind) {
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
