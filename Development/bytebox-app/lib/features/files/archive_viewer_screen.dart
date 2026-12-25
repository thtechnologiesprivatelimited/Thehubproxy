import 'dart:io';

import 'package:archive/archive_io.dart';
import 'package:flutter/material.dart';
import 'package:open_filex/open_filex.dart';
import 'package:path_provider/path_provider.dart';

import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../download/media_store.dart';
import '../download/save_to_device.dart';
import '../upload/upload_manager_screen.dart' show fileIconFor;

/// In-app archive browser: lists the contents of a zip/tar/gz without needing
/// any external app (many devices — and the stock emulator — register no
/// handler for application/zip at all). Folders navigate in place, entries
/// open with the device default app after extraction, and single entries or
/// the whole archive extract into Download/ByteBox.
class ArchiveViewerScreen extends StatefulWidget {
  final String path; // local archive file, already downloaded/cached
  final String name; // display name, e.g. report.zip
  const ArchiveViewerScreen({super.key, required this.path, required this.name});

  /// Formats the in-app browser can parse. rar/7z stay on the OS-open path.
  static bool canBrowse(String name) {
    final n = name.toLowerCase();
    return n.endsWith('.zip') || n.endsWith('.tar') || n.endsWith('.tgz') || n.endsWith('.gz');
  }

  @override
  State<ArchiveViewerScreen> createState() => _ArchiveViewerScreenState();
}

class _ArchiveViewerScreenState extends State<ArchiveViewerScreen> {
  Archive? _archive;
  bool _loading = true;
  bool _corrupt = false;
  String? _password;
  String _cwd = ''; // current prefix inside the archive, '' = root, else 'docs/'

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _corrupt = false;
    });
    try {
      final archive = await Future(() => _decode());
      if (!mounted) return;
      setState(() {
        _archive = archive;
        _loading = false;
      });
    } catch (_) {
      if (!mounted) return;
      // Encrypted zips surface as a decode failure — offer a password retry
      // once before declaring the archive unreadable.
      if (widget.name.toLowerCase().endsWith('.zip') && _password == null) {
        final pw = await _askPassword();
        if (pw != null && pw.isNotEmpty) {
          _password = pw;
          return _load();
        }
      }
      setState(() {
        _loading = false;
        _corrupt = true;
      });
    }
  }

  Archive _decode() {
    final n = widget.name.toLowerCase();
    if (n.endsWith('.zip')) {
      return ZipDecoder().decodeStream(InputFileStream(widget.path), password: _password);
    }
    if (n.endsWith('.tar')) {
      return TarDecoder().decodeStream(InputFileStream(widget.path));
    }
    if (n.endsWith('.tgz') || n.endsWith('.tar.gz')) {
      final inflated = GZipDecoder().decodeBytes(File(widget.path).readAsBytesSync());
      return TarDecoder().decodeBytes(inflated);
    }
    // Plain .gz = a single compressed file named after the archive.
    final inflated = GZipDecoder().decodeBytes(File(widget.path).readAsBytesSync());
    final inner = widget.name.substring(0, widget.name.length - 3);
    return Archive()..add(ArchiveFile.typedData(inner.split('/').last, inflated));
  }

  Future<String?> _askPassword() {
    final ctrl = TextEditingController();
    return showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: AppColors.surface,
        title: Text('Password required', style: AppText.title()),
        content: TextField(
          controller: ctrl,
          obscureText: true,
          autofocus: true,
          decoration: const InputDecoration(hintText: 'Archive password'),
          onSubmitted: (v) => Navigator.pop(ctx, v),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
          TextButton(onPressed: () => Navigator.pop(ctx, ctrl.text), child: const Text('Unlock')),
        ],
      ),
    );
  }

  /// Normalised entry names under the current folder: immediate subfolders and
  /// the files sitting directly in it (zip entries carry full paths).
  ({List<String> dirs, List<ArchiveFile> files}) _listing() {
    final dirs = <String>{};
    final files = <ArchiveFile>[];
    for (final f in _archive!) {
      var n = f.name.replaceAll('\\', '/');
      while (n.startsWith('./') || n.startsWith('/')) {
        n = n.startsWith('./') ? n.substring(2) : n.substring(1);
      }
      if (n.isEmpty || !n.startsWith(_cwd)) continue;
      final rest = n.substring(_cwd.length);
      if (rest.isEmpty) continue;
      final slash = rest.indexOf('/');
      if (slash == -1) {
        if (f.isFile) files.add(f);
      } else if (slash > 0) {
        dirs.add(rest.substring(0, slash));
      }
    }
    final d = dirs.toList()..sort((a, b) => a.toLowerCase().compareTo(b.toLowerCase()));
    files.sort((a, b) => a.name.toLowerCase().compareTo(b.name.toLowerCase()));
    return (dirs: d, files: files);
  }

  /// Writes an entry to the private cache and returns its path (basename only —
  /// never trust archive paths on disk).
  Future<String> _extractToTemp(ArchiveFile f) async {
    final bytes = f.readBytes();
    if (bytes == null) throw const FormatException('empty entry');
    final dir = await getTemporaryDirectory();
    final safe = f.name.split('/').last.replaceAll(RegExp(r'[\\/:*?"<>|]'), '_');
    final out = File('${dir.path}/bytebox_archive/$safe');
    await out.parent.create(recursive: true);
    await out.writeAsBytes(bytes, flush: true);
    return out.path;
  }

  Future<void> _openEntry(ArchiveFile f) async {
    final messenger = ScaffoldMessenger.of(context);
    try {
      final path = await _extractToTemp(f);
      final base = f.name.split('/').last;
      final mime = guessMime(base);
      final res = await OpenFilex.open(path, type: mime == 'application/octet-stream' ? null : mime);
      if (res.type != ResultType.done) {
        messenger.showSnackBar(SnackBar(content: Text('No app on your device can open $base')));
      }
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not read this entry')));
    }
  }

  String _mediaStoreKind(String mime) {
    if (mime.startsWith('image/')) return 'image';
    if (mime.startsWith('video/')) return 'video';
    if (mime.startsWith('audio/')) return 'audio';
    return 'other';
  }

  Future<void> _saveEntry(ArchiveFile f) async {
    final messenger = ScaffoldMessenger.of(context);
    try {
      final path = await _extractToTemp(f);
      final base = f.name.split('/').last;
      final mime = guessMime(base);
      final saved = await MediaStoreSaver.saveToDownloads(srcPath: path, name: base, mime: mime, kind: _mediaStoreKind(mime));
      messenger.showSnackBar(SnackBar(
        content: Text(saved != null ? 'Saved to ${saved.label}' : 'Could not save $base'),
      ));
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not read this entry')));
    }
  }

  Future<void> _extractAll() async {
    final entries = _archive!.where((f) => f.isFile).toList();
    if (entries.isEmpty) return;
    final messenger = ScaffoldMessenger.of(context);
    final progress = ValueNotifier<int>(0);
    showDialog(
      context: context,
      barrierDismissible: false,
      builder: (_) => Dialog(
        backgroundColor: AppColors.surface,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 22),
          child: ValueListenableBuilder<int>(
            valueListenable: progress,
            builder: (_, done, _) => Row(mainAxisSize: MainAxisSize.min, children: [
              const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.5, color: AppColors.primary)),
              const SizedBox(width: 18),
              Text('Extracting $done/${entries.length}…', style: AppText.body()),
            ]),
          ),
        ),
      ),
    );
    var saved = 0;
    for (final f in entries) {
      try {
        final path = await _extractToTemp(f);
        final base = f.name.split('/').last;
        final mime = guessMime(base);
        final res = await MediaStoreSaver.saveToDownloads(srcPath: path, name: base, mime: mime, kind: _mediaStoreKind(mime));
        if (res != null) saved++;
      } catch (_) {/* count as failed */}
      progress.value++;
    }
    if (!mounted) return;
    Navigator.of(context, rootNavigator: true).pop();
    final failed = entries.length - saved;
    messenger.showSnackBar(SnackBar(
      content: Text(failed == 0
          ? 'Extracted $saved files to Download/ByteBox'
          : 'Extracted $saved files to Download/ByteBox ($failed failed)'),
    ));
  }

  @override
  Widget build(BuildContext context) {
    return PopScope(
      canPop: _cwd.isEmpty,
      onPopInvokedWithResult: (didPop, _) {
        if (didPop) return;
        // Back walks up one folder before leaving the archive.
        final trimmed = _cwd.substring(0, _cwd.length - 1);
        final slash = trimmed.lastIndexOf('/');
        setState(() => _cwd = slash == -1 ? '' : trimmed.substring(0, slash + 1));
      },
      child: AuroraScaffold(
        appBar: AppBar(
          title: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(widget.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.title()),
            if (_cwd.isNotEmpty)
              Text(_cwd, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.caption(color: AppColors.textSecondary)),
          ]),
          actions: [
            if (_archive != null && _archive!.any((f) => f.isFile))
              IconButton(
                tooltip: 'Extract all to device',
                icon: const Icon(Icons.drive_file_move_outline, color: AppColors.primary),
                onPressed: _extractAll,
              ),
          ],
        ),
        body: _loading
            ? const Center(child: CircularProgressIndicator(color: AppColors.primary))
            : _corrupt
                ? _errorState()
                : _list(),
      ),
    );
  }

  Widget _errorState() {
    return Center(
      child: Column(mainAxisSize: MainAxisSize.min, children: [
        const Icon(Icons.folder_zip_rounded, size: 48, color: AppColors.textSecondary),
        const SizedBox(height: 12),
        Text("Couldn't read this archive", style: AppText.body(color: AppColors.textSecondary)),
      ]),
    );
  }

  Widget _list() {
    final l = _listing();
    if (l.dirs.isEmpty && l.files.isEmpty) {
      return Center(child: Text('This archive is empty', style: AppText.body(color: AppColors.textSecondary)));
    }
    return ListView(
      padding: const EdgeInsets.symmetric(vertical: 6),
      children: [
        for (final d in l.dirs)
          _row(
            icon: Icons.folder_rounded,
            color: AppColors.primary,
            name: d,
            subtitle: 'Folder',
            onTap: () => setState(() => _cwd = '$_cwd$d/'),
          ),
        for (final f in l.files)
          _row(
            icon: fileIconFor(f.name).$1,
            color: fileIconFor(f.name).$2,
            name: f.name.split('/').last,
            subtitle: formatBytes(f.size),
            onTap: () => _openEntry(f),
            onSave: () => _saveEntry(f),
          ),
      ],
    );
  }

  Widget _row({
    required IconData icon,
    required Color color,
    required String name,
    required String subtitle,
    required VoidCallback onTap,
    VoidCallback? onSave,
  }) {
    return ListTile(
      onTap: onTap,
      leading: Container(
        width: 42,
        height: 42,
        decoration: BoxDecoration(color: color.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(10)),
        child: Icon(icon, color: color, size: 22),
      ),
      title: Text(name, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.body().copyWith(fontWeight: FontWeight.w600)),
      subtitle: Text(subtitle, style: AppText.caption(color: AppColors.textSecondary)),
      trailing: onSave == null
          ? const Icon(Icons.chevron_right_rounded, color: AppColors.textSecondary)
          : IconButton(
              tooltip: 'Save to device',
              icon: const Icon(Icons.download_rounded, color: AppColors.textSecondary, size: 22),
              onPressed: onSave,
            ),
    );
  }
}
