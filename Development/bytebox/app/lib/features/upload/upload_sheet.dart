import 'dart:async';
import 'dart:io';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';

import '../../core/analytics.dart';
import '../../core/api_client.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/glass.dart';
import 'upload_manager.dart';
import 'upload_manager_screen.dart';
import 'upload_network_dialog.dart';
import 'upload_prefs.dart';

/// Presents the Add-to-ByteBox sheet: a 2×2 source grid that, on a successful
/// pick, hands the files to the app-wide [UploadManager] and shows live
/// progress. Uploads continue in the manager even after this sheet is closed —
/// the full queue (with pause/resume/retry/cancel) lives on the Upload Manager
/// screen.
///
/// Pass [folderId] to upload everything into a specific folder (used by the
/// folder-upload flow); null uploads to the account root.
Future<void> showUploadSheet(BuildContext context, WidgetRef ref, {String? folderId}) {
  return showModalBottomSheet<void>(
    context: context,
    backgroundColor: Colors.transparent,
    isScrollControlled: true,
    builder: (_) => _UploadSheet(folderId: folderId),
  );
}

enum _UploadSource { photo, video, document, zip, application }

class _UploadSheet extends ConsumerStatefulWidget {
  final String? folderId;
  const _UploadSheet({this.folderId});

  @override
  ConsumerState<_UploadSheet> createState() => _UploadSheetState();
}

class _UploadSheetState extends ConsumerState<_UploadSheet> {
  // Once files are handed to the manager, the sheet flips to its progress view.
  bool _started = false;
  bool _picking = false;

  // ── Picking ────────────────────────────────────────────────────────────────

  Future<void> _pick(_UploadSource source) async {
    if (_picking) return;
    _picking = true;
    // Upload method mix (photos vs media vs files vs folder) — a UX signal the
    // server can't see.
    ref.read(analyticsProvider).uploadStarted(source.name);
    // First-upload is the other measured retention lever (16.7% → 45.5%
    // second-day return), so it gets its own event — but ONLY the first time.
    // Emitting it on every upload would make the name a lie and the funnel
    // uncountable.
    unawaited(_markFirstUpload(ref, source.name));
    try {
      List<String> paths = const [];
      try {
        switch (source) {
          case _UploadSource.photo:
            final xs = await ImagePicker().pickMultiImage();
            paths = xs.map((x) => x.path).toList();
          case _UploadSource.video:
            final res = await FilePicker.platform.pickFiles(allowMultiple: true, type: FileType.video);
            paths = (res?.files ?? const []).map((f) => f.path).whereType<String>().toList();
          case _UploadSource.document:
            final res = await FilePicker.platform.pickFiles(
              allowMultiple: true,
              type: FileType.custom,
              allowedExtensions: const ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'csv', 'rtf', 'odt', 'md'],
            );
            paths = (res?.files ?? const []).map((f) => f.path).whereType<String>().toList();
          case _UploadSource.zip:
            final res = await FilePicker.platform.pickFiles(
              allowMultiple: true,
              type: FileType.custom,
              allowedExtensions: const ['zip', 'rar', '7z', 'tar', 'gz'],
            );
            paths = (res?.files ?? const []).map((f) => f.path).whereType<String>().toList();
          case _UploadSource.application:
            final res = await FilePicker.platform.pickFiles(
              allowMultiple: true,
              type: FileType.custom,
              allowedExtensions: const ['apk', 'exe', 'ipa', 'dmg', 'msi', 'deb', 'appimage'],
            );
            paths = (res?.files ?? const []).map((f) => f.path).whereType<String>().toList();
        }
      } catch (_) {
        _pickError();
        return;
      }
      if (paths.isEmpty) return; // cancelled — stay on the grid
      await _startUpload([for (final p in paths) _reqFromPath(p)]);
    } finally {
      _picking = false;
    }
  }

  void _pickError() {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text('Could not pick that file', style: AppText.body())),
    );
  }

  /// Builds an upload request from a local file path (size best-effort).
  UploadRequest _reqFromPath(String path, {String? folderId}) {
    final f = File(path);
    int size = 0;
    try {
      size = f.lengthSync();
    } catch (_) {/* unknown */}
    return UploadRequest(
      name: path.split('/').last,
      filePath: path,
      folderId: folderId ?? widget.folderId,
      sizeBytes: size,
    );
  }

  // ── Start ──────────────────────────────────────────────────────────────────

  /// Resolves the network preference (asking when there's no remembered choice),
  /// hands the batch to the manager, and flips to the progress view. The manager
  /// enforces the preference and runs the transfers independent of this sheet.
  Future<void> _startUpload(List<UploadRequest> reqs) async {
    if (reqs.isEmpty) return;
    final est = reqs.fold<int>(0, (s, r) => s + r.sizeBytes);
    final notifier = ref.read(uploadPrefsProvider.notifier);
    final prefs = await notifier.current();
    if (!prefs.remember) {
      final current = await currentNetwork();
      if (!mounted) return;
      final chosen = await showUploadNetworkDialog(context, estimatedBytes: est, current: current, initial: prefs);
      if (chosen == null) return; // backed out — don't enqueue
      await notifier.save(network: chosen.network, remember: chosen.remember);
    }
    ref.read(uploadManagerProvider.notifier).enqueue(reqs);
    if (mounted) setState(() => _started = true);
  }

  // ── UI ─────────────────────────────────────────────────────────────────────

  @override
  Widget build(BuildContext context) {
    final bottomInset = MediaQuery.of(context).viewInsets.bottom;
    final safeBottom = MediaQuery.of(context).padding.bottom;

    return Padding(
      padding: EdgeInsets.fromLTRB(12, 0, 12, bottomInset + safeBottom + 12),
      child: GlassCard(
        strong: true,
        radius: AppRadii.sheet,
        glowColor: AppColors.accentViolet,
        padding: const EdgeInsets.fromLTRB(20, 12, 20, 20),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Center(
              child: Container(
                width: 40,
                height: 4,
                decoration: BoxDecoration(
                  color: Colors.white.withValues(alpha: 0.18),
                  borderRadius: BorderRadius.circular(2),
                ),
              ),
            ),
            const SizedBox(height: 18),
            Text(_started ? 'Uploading' : 'Add to ByteBox', style: AppText.h2()),
            const SizedBox(height: 18),
            _started ? _progressView() : _grid(),
          ],
        ),
      ),
    );
  }

  Widget _grid() {
    const tiles = [
      (_UploadSource.photo, Icons.photo_rounded, 'Photos'),
      (_UploadSource.video, Icons.movie_rounded, 'Videos'),
      (_UploadSource.document, Icons.description_rounded, 'Documents'),
      (_UploadSource.zip, Icons.folder_zip_rounded, 'ZIP'),
      (_UploadSource.application, Icons.android_rounded, 'Application'),
    ];

    return GridView.count(
      shrinkWrap: true,
      physics: const NeverScrollableScrollPhysics(),
      crossAxisCount: 2,
      mainAxisSpacing: 12,
      crossAxisSpacing: 12,
      childAspectRatio: 1.45,
      children: [
        for (final (source, icon, label) in tiles)
          _SourceTile(icon: icon, label: label, onTap: () => _pick(source)),
      ]
          .animate(interval: 40.ms)
          .fadeIn(duration: AppDur.entrance)
          .slideY(begin: 0.06, curve: Curves.easeOutCubic),
    );
  }

  Widget _progressView() {
    final mgr = ref.watch(uploadManagerProvider);
    final active = mgr.active;
    final completed = mgr.completed.length;
    final failed = mgr.failed.length;
    final inFlight = active.length;
    final batchTotal = inFlight + completed + failed;
    final overall = mgr.batchProgress;
    final allDone = inFlight == 0;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            const AuroraIconTile(icon: Icons.cloud_upload_rounded),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    allDone
                        ? (failed == 0 ? 'Uploads complete' : '$completed done · $failed failed')
                        : 'Uploading $inFlight ${inFlight == 1 ? 'file' : 'files'}',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: AppText.title(),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    '$completed of $batchTotal done',
                    style: AppText.caption(
                      color: failed > 0 ? AppColors.danger : AppColors.textSecondary,
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(width: 12),
            Text(
              '${(overall * 100).round()}%',
              style: AppText.number(18, weight: FontWeight.w700, color: AppColors.accentCyan),
            ),
          ],
        ),
        const SizedBox(height: 14),
        ClipRRect(
          borderRadius: BorderRadius.circular(6),
          child: LinearProgressIndicator(
            value: overall,
            minHeight: 6,
            backgroundColor: Colors.white.withValues(alpha: 0.08),
            valueColor: AlwaysStoppedAnimation<Color>(AppColors.accentCyan),
          ),
        ),
        const SizedBox(height: 16),
        if (active.isNotEmpty)
          ConstrainedBox(
            constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.28),
            child: ListView.separated(
              shrinkWrap: true,
              itemCount: active.length,
              separatorBuilder: (_, _) => const SizedBox(height: 8),
              itemBuilder: (_, i) => _ActiveRow(item: active[i]),
            ),
          ),
        const SizedBox(height: 16),
        Row(
          children: [
            Expanded(
              child: _SheetButton(
                icon: Icons.list_alt_rounded,
                label: 'Upload manager',
                onTap: () => Navigator.of(context).push(
                  MaterialPageRoute(builder: (_) => const UploadManagerScreen()),
                ),
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: _SheetButton(
                icon: Icons.check_rounded,
                label: 'Done',
                primary: true,
                onTap: () => Navigator.of(context).pop(),
              ),
            ),
          ],
        ),
        const SizedBox(height: 6),
        Text(
          'Uploads keep going if you close this — track them in the Upload manager.',
          style: AppText.caption(color: AppColors.textTertiary),
        ),
      ],
    ).animate().fadeIn(duration: AppDur.standard);
  }
}

/// A compact active-upload row (name + live progress) for the sheet.
class _ActiveRow extends StatelessWidget {
  final UploadItem item;
  const _ActiveRow({required this.item});

  @override
  Widget build(BuildContext context) {
    final uploading = item.state == UploadItemState.uploading;
    return Row(
      children: [
        Icon(
          uploading ? Icons.cloud_upload_rounded : Icons.schedule_rounded,
          size: 18,
          color: uploading ? AppColors.accentCyan : AppColors.textTertiary,
        ),
        const SizedBox(width: 10),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(item.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.body()),
              if (uploading) ...[
                const SizedBox(height: 5),
                ClipRRect(
                  borderRadius: BorderRadius.circular(4),
                  child: LinearProgressIndicator(
                    value: item.progress,
                    minHeight: 4,
                    backgroundColor: Colors.white.withValues(alpha: 0.08),
                    valueColor: AlwaysStoppedAnimation<Color>(AppColors.accentCyan),
                  ),
                ),
              ],
            ],
          ),
        ),
        const SizedBox(width: 10),
        SizedBox(
          width: 44,
          child: Text(
            uploading ? '${(item.progress * 100).round()}%' : 'Queued',
            textAlign: TextAlign.end,
            style: AppText.caption(color: uploading ? AppColors.accentCyan : AppColors.textTertiary),
          ),
        ),
      ],
    );
  }
}

class _SheetButton extends StatelessWidget {
  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final bool primary;
  const _SheetButton({required this.icon, required this.label, required this.onTap, this.primary = false});

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Colors.transparent,
      child: InkWell(
        borderRadius: BorderRadius.circular(AppRadii.button),
        onTap: onTap,
        child: Container(
          height: 46,
          alignment: Alignment.center,
          decoration: BoxDecoration(
            gradient: primary ? AppGradients.button : null,
            color: primary ? null : AppColors.surface,
            borderRadius: BorderRadius.circular(AppRadii.button),
            border: Border.all(color: primary ? Colors.transparent : AppColors.borderSubtle),
          ),
          // scaleDown keeps a long label (e.g. "Upload manager") on one line in
          // the fixed half-width slot instead of overflowing on small screens.
          child: FittedBox(
            fit: BoxFit.scaleDown,
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(icon, size: 18, color: primary ? AppColors.textOnAccent : AppColors.primary),
                const SizedBox(width: 8),
                Text(
                  label,
                  style: AppText.title(color: primary ? AppColors.textOnAccent : AppColors.primary)
                      .copyWith(fontWeight: FontWeight.w700),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _SourceTile extends StatelessWidget {
  final IconData icon;
  final String label;
  final VoidCallback onTap;
  const _SourceTile({required this.icon, required this.label, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return GlassCard(
      radius: AppRadii.listRow,
      padding: const EdgeInsets.all(14),
      onTap: onTap,
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          AuroraIconTile(icon: icon),
          const Spacer(),
          Text(label, style: AppText.title()),
        ],
      ),
    );
  }
}


const _kFirstUploadLogged = 'activation.first_upload.logged';

/// Emits `activation.first_upload` exactly once per install. Guarded in secure
/// storage rather than by counting files: the count needs a network round trip,
/// and this runs on the tap that starts an upload.
Future<void> _markFirstUpload(WidgetRef ref, String source) async {
  final store = ref.read(secureStorageProvider);
  try {
    if (await store.read(key: _kFirstUploadLogged) == 'true') return;
    await store.write(key: _kFirstUploadLogged, value: 'true');
  } catch (_) {
    return; // storage unavailable: skip rather than emit it on every upload
  }
  ref.read(analyticsProvider).firstUpload(source);
}
