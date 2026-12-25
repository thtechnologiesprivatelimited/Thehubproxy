import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../core/api_client.dart';
import '../core/models.dart';
import '../theme/tokens.dart';
import '../theme/typography.dart';
import 'glass.dart';

/// Auth headers for loading private thumbnails. The access token lasts 24h, so
/// it's stable across a session; caching it here avoids re-reading the token for
/// every tile in a long list.
final _thumbHeadersProvider = FutureProvider<Map<String, String>>(
  (ref) => ref.read(apiClientProvider).authHeaders(),
);

/// Leading visual for a file tile. Shows a real thumbnail for images (the file
/// content, downsampled in memory + disk-cached) and videos (the transcoded
/// poster), falling back to the kind icon for other files, while a video is still
/// transcoding, or if the image fails to load.
class _FileThumb extends ConsumerWidget {
  final FileItem file;
  final double size;
  final double iconSize;
  const _FileThumb({required this.file, this.size = 42, this.iconSize = 20});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final fallback = AuroraIconTile(icon: iconForKind(file.kind), size: size, iconSize: iconSize);
    final isImage = file.kind == FileKind.image;
    final isVideo = file.kind == FileKind.video;
    if ((!isImage && !isVideo) || file.processing) return fallback;
    final headers = ref.watch(_thumbHeadersProvider).asData?.value;
    if (headers == null) return fallback; // until the token resolves
    final api = ref.read(apiClientProvider);
    final url = isVideo ? api.filePosterUrl(file.id) : api.fileContentUrl(file.id);
    final cachePx = (size * MediaQuery.of(context).devicePixelRatio).round();
    return ClipRRect(
      borderRadius: BorderRadius.circular(size * 0.27),
      child: SizedBox(
        width: size,
        height: size,
        child: Stack(
          fit: StackFit.expand,
          children: [
            CachedNetworkImage(
              imageUrl: url,
              httpHeaders: headers,
              fit: BoxFit.cover,
              memCacheWidth: cachePx,
              fadeInDuration: const Duration(milliseconds: 150),
              placeholder: (_, _) => fallback,
              errorWidget: (_, _, _) => fallback,
            ),
            if (isVideo)
              Center(
                child: Icon(Icons.play_circle_fill_rounded,
                    color: Colors.white.withValues(alpha: 0.92), size: iconSize + 4),
              ),
          ],
        ),
      ),
    );
  }
}

IconData iconForKind(FileKind kind) {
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

String _metaLine(FileItem f) {
  final size = formatBytes(f.sizeBytes);
  if (f.createdAt == null) return size;
  try {
    final d = DateTime.parse(f.createdAt!).toLocal();
    return '$size · ${DateFormat('MMM d').format(d)}';
  } catch (_) {
    return size;
  }
}

/// A file row — aurora icon tile, name, tabular meta, status trailing. Use
/// `glass: true` for the first viewport, solid for deep scroll (restraint).
class FileRow extends StatelessWidget {
  final FileItem file;
  final VoidCallback? onTap;
  /// Opens the file actions sheet (share link / star / delete). Surfaced as a
  /// trailing button and a long-press, so sharing is reachable for every file,
  /// including videos and images that open straight into a viewer on tap.
  final VoidCallback? onMore;
  final bool glass;

  /// When true the row shows a selection checkbox and [onTap] toggles selection.
  final bool selectionMode;
  final bool selected;

  /// Long-press handler. Used to ENTER selection mode (Drive-style). When null,
  /// long-press does nothing — it must never open the actions sheet.
  final VoidCallback? onLongPress;
  const FileRow({
    super.key,
    required this.file,
    this.onTap,
    this.onMore,
    this.glass = false,
    this.selectionMode = false,
    this.selected = false,
    this.onLongPress,
  });

  @override
  Widget build(BuildContext context) {
    final content = Row(
      children: [
        if (selectionMode) ...[
          Icon(
            selected ? Icons.check_circle_rounded : Icons.radio_button_unchecked_rounded,
            color: selected ? AppColors.primary : AppColors.textTertiary,
            size: 24,
          ),
          const SizedBox(width: 10),
        ],
        _FileThumb(file: file),
        const SizedBox(width: 12),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(file.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.title()),
              const SizedBox(height: 2),
              Text(
                file.processing ? 'Transcoding…' : _metaLine(file),
                style: file.processing
                    ? AppText.caption(color: AppColors.warning)
                    : AppText.tabular(AppText.caption()),
              ),
            ],
          ),
        ),
        if (!selectionMode) ...[
          if (file.processing)
            const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2, color: AppColors.warning))
          else
            const Icon(Icons.check_circle_rounded, color: AppColors.success, size: 18),
          if (onMore != null)
            IconButton(
              onPressed: onMore,
              tooltip: 'More',
              visualDensity: VisualDensity.compact,
              splashRadius: 22,
              icon: const Icon(Icons.more_vert_rounded, color: AppColors.textSecondary, size: 20),
            )
          else
            const SizedBox(width: 4),
        ],
      ],
    );
    final trailingPad = (!selectionMode && onMore != null) ? 4.0 : 12.0;
    final padding = EdgeInsets.fromLTRB(12, 12, trailingPad, 12);
    final inner = glass
        ? GlassCard(padding: padding, radius: AppRadii.listRow, onTap: onTap, child: content)
        : SolidCard(padding: padding, onTap: onTap, child: content);
    final card = selected
        ? Container(
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(AppRadii.listRow + 2),
              border: Border.all(color: AppColors.primary, width: 1.5),
            ),
            child: inner,
          )
        : inner;
    if (onLongPress == null) return card;
    return GestureDetector(onLongPress: onLongPress, child: card);
  }
}

/// Compact square card for the Files grid view — a large aurora icon over the
/// name and meta. Same API surface as [FileRow] so the screen swaps freely.
class FileTile extends StatelessWidget {
  final FileItem file;
  final VoidCallback? onTap;
  final VoidCallback? onMore;
  final bool selectionMode;
  final bool selected;
  final VoidCallback? onLongPress;
  const FileTile({
    super.key,
    required this.file,
    this.onTap,
    this.onMore,
    this.selectionMode = false,
    this.selected = false,
    this.onLongPress,
  });

  @override
  Widget build(BuildContext context) {
    final body = Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisAlignment: MainAxisAlignment.center,
      children: [
        _FileThumb(file: file, size: 54, iconSize: 26),
        const SizedBox(height: 12),
        Text(file.name, maxLines: 2, overflow: TextOverflow.ellipsis, style: AppText.title()),
        const SizedBox(height: 3),
        Text(
          file.processing ? 'Transcoding…' : _metaLine(file),
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: file.processing
              ? AppText.caption(color: AppColors.warning)
              : AppText.tabular(AppText.caption()),
        ),
      ],
    );

    // Top-right corner: selection check in select mode, else a More button.
    final corner = selectionMode
        ? Icon(
            selected ? Icons.check_circle_rounded : Icons.radio_button_unchecked_rounded,
            color: selected ? AppColors.primary : AppColors.textTertiary,
            size: 22,
          )
        : (onMore != null
            ? IconButton(
                onPressed: onMore,
                tooltip: 'More',
                visualDensity: VisualDensity.compact,
                splashRadius: 20,
                padding: EdgeInsets.zero,
                constraints: const BoxConstraints(),
                icon: const Icon(Icons.more_vert_rounded, color: AppColors.textSecondary, size: 20),
              )
            : const SizedBox.shrink());

    final content = Stack(
      children: [
        Padding(padding: const EdgeInsets.only(top: 2), child: body),
        Positioned(top: 0, right: 0, child: corner),
      ],
    );

    const padding = EdgeInsets.fromLTRB(14, 14, 8, 14);
    final inner = SolidCard(padding: padding, onTap: onTap, child: content);
    final card = selected
        ? Container(
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(AppRadii.listRow + 2),
              border: Border.all(color: AppColors.primary, width: 1.5),
            ),
            child: inner,
          )
        : inner;
    if (onLongPress == null) return card;
    return GestureDetector(onLongPress: onLongPress, child: card);
  }
}

/// Compact square card for a folder in the Files grid view.
class FolderTile extends StatelessWidget {
  final Folder folder;
  final VoidCallback? onTap;
  final VoidCallback? onMore;
  final bool selectionMode;
  final bool selected;
  final VoidCallback? onLongPress;
  const FolderTile({
    super.key,
    required this.folder,
    this.onTap,
    this.onMore,
    this.selectionMode = false,
    this.selected = false,
    this.onLongPress,
  });

  @override
  Widget build(BuildContext context) {
    final body = Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisAlignment: MainAxisAlignment.center,
      children: [
        const AuroraIconTile(icon: Icons.folder_rounded, size: 54, iconSize: 26),
        const SizedBox(height: 12),
        Text(folder.name, maxLines: 2, overflow: TextOverflow.ellipsis, style: AppText.title()),
        const SizedBox(height: 3),
        Text('Folder', style: AppText.caption()),
      ],
    );
    final corner = selectionMode
        ? Icon(
            selected ? Icons.check_circle_rounded : Icons.radio_button_unchecked_rounded,
            color: selected ? AppColors.primary : AppColors.textTertiary,
            size: 22,
          )
        : (onMore != null
            ? IconButton(
                onPressed: onMore,
                tooltip: 'More',
                visualDensity: VisualDensity.compact,
                splashRadius: 20,
                padding: EdgeInsets.zero,
                constraints: const BoxConstraints(),
                icon: const Icon(Icons.more_vert_rounded, color: AppColors.textSecondary, size: 20),
              )
            : const SizedBox.shrink());
    final content = Stack(
      children: [
        Padding(padding: const EdgeInsets.only(top: 2), child: body),
        Positioned(top: 0, right: 0, child: corner),
      ],
    );
    const padding = EdgeInsets.fromLTRB(14, 14, 8, 14);
    final inner = SolidCard(padding: padding, onTap: onTap, child: content);
    final card = selected
        ? Container(
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(AppRadii.listRow + 2),
              border: Border.all(color: AppColors.primary, width: 1.5),
            ),
            child: inner,
          )
        : inner;
    if (onLongPress == null) return card;
    return GestureDetector(onLongPress: onLongPress, child: card);
  }
}

class FolderRow extends StatelessWidget {
  final Folder folder;
  final VoidCallback? onTap;

  /// Opens folder actions (rename / move / delete). Surfaced as a trailing
  /// button; long-press is reserved for entering selection.
  final VoidCallback? onMore;
  final bool glass;
  final bool selectionMode;
  final bool selected;
  final VoidCallback? onLongPress;
  const FolderRow({
    super.key,
    required this.folder,
    this.onTap,
    this.onMore,
    this.glass = false,
    this.selectionMode = false,
    this.selected = false,
    this.onLongPress,
  });

  @override
  Widget build(BuildContext context) {
    final content = Row(
      children: [
        if (selectionMode) ...[
          Icon(
            selected ? Icons.check_circle_rounded : Icons.radio_button_unchecked_rounded,
            color: selected ? AppColors.primary : AppColors.textTertiary,
            size: 24,
          ),
          const SizedBox(width: 10),
        ],
        const AuroraIconTile(icon: Icons.folder_rounded),
        const SizedBox(width: 12),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(folder.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.title()),
              const SizedBox(height: 2),
              Text('Folder', style: AppText.caption()),
            ],
          ),
        ),
        if (!selectionMode)
          if (onMore != null)
            IconButton(
              onPressed: onMore,
              tooltip: 'More',
              visualDensity: VisualDensity.compact,
              splashRadius: 22,
              icon: const Icon(Icons.more_vert_rounded, color: AppColors.textSecondary, size: 20),
            )
          else
            const Icon(Icons.chevron_right_rounded, color: AppColors.textTertiary),
      ],
    );
    final padding = EdgeInsets.fromLTRB(12, 12, (!selectionMode && onMore != null) ? 4 : 12, 12);
    final inner = glass
        ? GlassCard(padding: padding, radius: AppRadii.listRow, onTap: onTap, child: content)
        : SolidCard(padding: padding, onTap: onTap, child: content);
    final card = selected
        ? Container(
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(AppRadii.listRow + 2),
              border: Border.all(color: AppColors.primary, width: 1.5),
            ),
            child: inner,
          )
        : inner;
    if (onLongPress == null) return card;
    return GestureDetector(onLongPress: onLongPress, child: card);
  }
}
