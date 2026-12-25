import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/models.dart';
import '../upload/upload_manager_screen.dart';
import 'download_manager.dart';

/// Maps a server file kind to the public-storage collection group the native
/// MediaStore helper understands.
String downloadKind(FileKind k) {
  switch (k) {
    case FileKind.image:
      return 'image';
    case FileKind.video:
      return 'video';
    case FileKind.audio:
      return 'audio';
    case FileKind.doc:
    case FileKind.archive:
    case FileKind.app:
    case FileKind.other:
      return 'other';
  }
}

const _mimes = <String, String>{
  'jpg': 'image/jpeg', 'jpeg': 'image/jpeg', 'png': 'image/png', 'gif': 'image/gif',
  'webp': 'image/webp', 'heic': 'image/heic', 'heif': 'image/heic', 'bmp': 'image/bmp', 'tiff': 'image/tiff',
  'mp4': 'video/mp4', 'mov': 'video/quicktime', 'mkv': 'video/x-matroska', 'webm': 'video/webm',
  'avi': 'video/x-msvideo', 'm4v': 'video/x-m4v', '3gp': 'video/3gpp',
  'mp3': 'audio/mpeg', 'm4a': 'audio/mp4', 'wav': 'audio/wav', 'aac': 'audio/aac', 'flac': 'audio/flac', 'ogg': 'audio/ogg',
  'pdf': 'application/pdf', 'txt': 'text/plain', 'csv': 'text/csv', 'md': 'text/markdown', 'rtf': 'application/rtf',
  'doc': 'application/msword', 'docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'xls': 'application/vnd.ms-excel', 'xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'ppt': 'application/vnd.ms-powerpoint', 'pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'odt': 'application/vnd.oasis.opendocument.text',
  'zip': 'application/zip', 'rar': 'application/vnd.rar', '7z': 'application/x-7z-compressed',
  'tar': 'application/x-tar', 'gz': 'application/gzip',
  'apk': 'application/vnd.android.package-archive',
};

/// Guesses a MIME type from a filename extension (default octet-stream). The
/// extension in the saved name drives file-manager opening either way.
String guessMime(String name) {
  final ext = name.contains('.') ? name.split('.').last.toLowerCase() : '';
  return _mimes[ext] ?? 'application/octet-stream';
}

/// Queues an owned file (Files tab / viewers) to download into public storage
/// and shows a snackbar with a shortcut to the Transfer List.
void saveFileToDevice(BuildContext context, WidgetRef ref, FileItem file) {
  HapticFeedback.selectionClick();
  ref.read(downloadManagerProvider.notifier).enqueue([
    DownloadRequest(
      name: file.name,
      fileId: file.id,
      sizeBytes: file.sizeBytes,
      scope: DownloadScope.owned,
      kind: downloadKind(file.kind),
      mime: guessMime(file.name),
    ),
  ]);
  _saved(context);
}

/// Queues a chat/channel attachment (by its scoped URL) to download. Derives the
/// provider container from [context], so callers (e.g. openAttachment) don't need
/// a WidgetRef. Fresh auth is applied on each attempt by the manager.
void saveAttachmentToDevice(
  BuildContext context, {
  required String fileId,
  required String url,
  required String name,
  required int sizeBytes,
  required FileKind kind,
}) {
  HapticFeedback.selectionClick();
  final container = ProviderScope.containerOf(context, listen: false);
  container.read(downloadManagerProvider.notifier).enqueue([
    DownloadRequest(
      name: name,
      fileId: fileId,
      url: url,
      sizeBytes: sizeBytes,
      scope: DownloadScope.url,
      kind: downloadKind(kind),
      mime: guessMime(name),
    ),
  ]);
  _saved(context);
}

void _saved(BuildContext context) {
  if (!context.mounted) return;
  // Capture the app-level messenger + navigator now, so the snackbar (and its
  // "View" action) still work after a bottom sheet the caller may close.
  final messenger = ScaffoldMessenger.of(context);
  final nav = Navigator.of(context);
  // Clear any previous one first. Snackbars QUEUE: saving three files showed
  // three in a row, each waiting out the one before it, so the bar looked
  // stuck on screen long after the transfers had finished — or failed.
  // clearSnackBars, not hideCurrentSnackBar. Hiding dismisses the one on
    // screen and then plays the NEXT queued one, so a backlog from repeated
    // taps reads as a bar that never leaves — each dismissal simply promotes
    // its successor. Clearing empties the queue so exactly one is shown.
    messenger.clearSnackBars();
  // See the note in video_player_screen: `duration` was not being honoured, so
  // the bar is closed on a timer we own.
  final bar = messenger.showSnackBar(SnackBar(
    // "Saving…" never resolves — the manager owns the outcome and reports it in
    // the Transfer List — so say where to look instead of narrating progress
    // this bar cannot see.
    content: const Text('Added to your downloads'),
    duration: const Duration(seconds: 3),
    action: SnackBarAction(
      label: 'View',
      onPressed: () => nav.push(MaterialPageRoute(builder: (_) => const UploadManagerScreen())),
    ),
  ));
  Timer(const Duration(seconds: 3), () {
    try {
      bar.close();
    } catch (_) {/* already gone */}
  });
}
