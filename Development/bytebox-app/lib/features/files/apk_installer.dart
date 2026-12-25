import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:open_filex/open_filex.dart';
import 'package:path_provider/path_provider.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';

/// Telegram-style flow for an app (.apk) file: stream it to disk with a live
/// progress percentage, then hand the finished file to the Android package
/// installer. Cancels cleanly, offers retry on failure, and works across Android
/// versions — open_filex ships its own FileProvider (so no manual content:// URI
/// wiring) and the manifest holds REQUEST_INSTALL_PACKAGES, so Android shows the
/// "Install unknown apps" prompt the first time.
Future<void> downloadAndInstallApk(BuildContext context, WidgetRef ref, FileItem file) {
  return showDialog(
    context: context,
    barrierDismissible: false,
    builder: (_) => _ApkInstallDialog(file: file),
  );
}

class _ApkInstallDialog extends ConsumerStatefulWidget {
  final FileItem file;
  const _ApkInstallDialog({required this.file});

  @override
  ConsumerState<_ApkInstallDialog> createState() => _ApkInstallDialogState();
}

class _ApkInstallDialogState extends ConsumerState<_ApkInstallDialog> {
  CancelToken _cancel = CancelToken();
  double _progress = 0;
  String? _error;
  bool _done = false;
  File? _target;

  @override
  void initState() {
    super.initState();
    _start();
  }

  @override
  void dispose() {
    if (!_cancel.isCancelled) _cancel.cancel();
    super.dispose();
  }

  Future<void> _start() async {
    if (_cancel.isCancelled) _cancel = CancelToken(); // fresh token for a retry
    setState(() {
      _error = null;
      _progress = 0;
      _done = false;
    });
    try {
      // App-specific external dir keeps prior downloads out of the user's gallery
      // and is covered by open_filex's FileProvider. Ensure a .apk extension so
      // the OS routes it to the package installer.
      final dir = await getExternalStorageDirectory() ?? await getTemporaryDirectory();
      final name = widget.file.name.toLowerCase().endsWith('.apk') ? widget.file.name : '${widget.file.name}.apk';
      final target = File('${dir.path}/$name');
      _target = target;
      await ref.read(apiClientProvider).downloadToFile(
        widget.file.id,
        target.path,
        cancelToken: _cancel,
        onReceiveProgress: (received, total) {
          if (total <= 0 || !mounted) return;
          setState(() => _progress = (received / total).clamp(0.0, 1.0));
        },
      );
      if (!mounted) return;
      setState(() => _done = true);
      await _install(target);
    } on DioException catch (e) {
      if (CancelToken.isCancel(e)) return; // user cancelled — dialog already gone
      if (mounted) setState(() => _error = 'Download failed. Check your connection and try again.');
    } catch (_) {
      if (mounted) setState(() => _error = 'Something went wrong. Please try again.');
    }
  }

  Future<void> _install(File apk) async {
    final messenger = ScaffoldMessenger.of(context);
    final nav = Navigator.of(context);
    final res = await OpenFilex.open(apk.path, type: 'application/vnd.android.package-archive');
    if (!mounted) return;
    nav.pop(); // close the progress dialog; the system installer is now foreground
    if (res.type != ResultType.done) {
      messenger.showSnackBar(SnackBar(
        content: Text(res.type == ResultType.permissionDenied
            ? 'Allow "Install unknown apps" for ByteBox, then open the file again.'
            : 'Could not open the installer for this file.'),
      ));
    }
  }

  void _cancelDownload() {
    if (!_cancel.isCancelled) _cancel.cancel('cancelled');
    _target?.delete().ignore(); // best-effort cleanup of the partial file
    Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final pct = (_progress * 100).round();
    final title = _error != null
        ? 'Download failed'
        : (_done ? 'Opening installer…' : 'Downloading app');
    return AlertDialog(
      backgroundColor: AppColors.surface,
      title: Text(title, style: AppText.title()),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(widget.file.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.caption(color: AppColors.textSecondary)),
          const SizedBox(height: 14),
          if (_error == null) ...[
            ClipRRect(
              borderRadius: BorderRadius.circular(6),
              child: LinearProgressIndicator(
                // Indeterminate until the first byte arrives, then determinate.
                value: _done ? 1 : (_progress == 0 ? null : _progress),
                minHeight: 8,
                backgroundColor: AppColors.divider,
                color: AppColors.primary,
              ),
            ),
            const SizedBox(height: 8),
            Text(_done ? 'Ready to install' : '$pct%', style: AppText.caption()),
          ] else
            Text(_error!, style: AppText.body(color: AppColors.textSecondary)),
        ],
      ),
      actions: [
        if (_error != null) ...[
          TextButton(onPressed: () => Navigator.of(context).pop(), child: Text('Close', style: AppText.body(color: AppColors.textSecondary))),
          TextButton(onPressed: _start, child: Text('Retry', style: AppText.body(color: AppColors.primary))),
        ] else if (!_done)
          TextButton(onPressed: _cancelDownload, child: Text('Cancel', style: AppText.body(color: AppColors.textSecondary))),
      ],
    );
  }
}
