import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart' show formatBytes;
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../download/download_manager.dart';
import '../files/file_actions.dart';
import 'upload_manager.dart';
import 'upload_sheet.dart';

/// TeraBox-style Transfer List: Upload / Download tabs, an Ongoing / Completed
/// filter, per-file progress + speed + ETA, and per-item pause/resume/retry
/// controls. Backed by [uploadManagerProvider] + [downloadManagerProvider] so it
/// reflects transfers started anywhere in the app.
class UploadManagerScreen extends ConsumerStatefulWidget {
  const UploadManagerScreen({super.key});

  @override
  ConsumerState<UploadManagerScreen> createState() => _UploadManagerScreenState();
}

class _UploadManagerScreenState extends ConsumerState<UploadManagerScreen> with SingleTickerProviderStateMixin {
  late final TabController _tabs = TabController(length: 2, vsync: this);
  bool _upShowCompleted = false; // Upload tab: false → Ongoing, true → Completed
  bool _dlShowCompleted = false; // Download tab

  @override
  void initState() {
    super.initState();
    // Rebuild on tab change so the AppBar "Clear" button targets the active tab.
    _tabs.addListener(() {
      if (mounted) setState(() {});
    });
  }

  @override
  void dispose() {
    _tabs.dispose();
    super.dispose();
  }

  bool get _onDownloads => _tabs.index == 1;

  @override
  Widget build(BuildContext context) {
    final up = ref.watch(uploadManagerProvider);
    final upCtrl = ref.read(uploadManagerProvider.notifier);
    final dl = ref.watch(downloadManagerProvider);
    final dlCtrl = ref.read(downloadManagerProvider.notifier);

    final upOngoing = up.items.where((i) => i.isActive || i.isPaused || i.isFailed).toList();
    final upDone = up.items.where((i) => i.isCompleted || i.isCancelled).toList();

    final dlOngoing = dl.items.where((i) => i.isActive || i.isPaused || i.isFailed).toList();
    final dlDone = dl.items.where((i) => i.isCompleted || i.isCancelled).toList();

    final canClear = _onDownloads ? dl.hasFinished : up.hasFinished;

    return AuroraScaffold(
      appBar: AppBar(
        title: Text('Transfer List', style: AppText.title()),
        actions: [
          if (canClear)
            TextButton(
              onPressed: _onDownloads ? () => _clearDownloads(dl, dlCtrl) : () => _clearUploads(up, upCtrl),
              child: Text('Clear all', style: AppText.body(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700)),
            ),
        ],
        bottom: TabBar(
          controller: _tabs,
          labelColor: AppColors.primary,
          unselectedLabelColor: AppColors.textSecondary,
          indicatorColor: AppColors.primary,
          indicatorSize: TabBarIndicatorSize.label,
          labelStyle: AppText.body().copyWith(fontWeight: FontWeight.w700),
          tabs: const [Tab(text: 'Upload'), Tab(text: 'Download')],
        ),
      ),
      body: TabBarView(
        controller: _tabs,
        children: [
          _uploadTab(up, upCtrl, upOngoing, upDone),
          _downloadTab(dl, dlCtrl, dlOngoing, dlDone),
        ],
      ),
      floatingActionButton: FloatingActionButton(
        onPressed: () => showUploadSheet(context, ref),
        backgroundColor: AppColors.primary,
        tooltip: 'Upload',
        child: const Icon(Icons.add_rounded, color: Colors.white),
      ),
    );
  }

  // ── Clear-all (per tab), with confirm-if-active + feedback ─────────────────
  Future<void> _clearUploads(UploadManagerState mgr, UploadManager ctrl) async {
    if (mgr.hasActive && !await _confirmClear()) return;
    ctrl.clearAll();
    _toast('Cleared finished uploads');
  }

  Future<void> _clearDownloads(DownloadManagerState mgr, DownloadManager ctrl) async {
    if (mgr.hasActive && !await _confirmClear()) return;
    ctrl.clearAll();
    _toast('Cleared finished downloads');
  }

  Future<bool> _confirmClear() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: AppColors.surface,
        title: Text('Clear finished transfers?', style: AppText.title()),
        content: Text('Active transfers keep running.', style: AppText.body(color: AppColors.textSecondary)),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text('Cancel', style: AppText.body(color: AppColors.textSecondary))),
          TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text('Clear', style: AppText.body(color: AppColors.primary))),
        ],
      ),
    );
    return ok == true;
  }

  void _toast(String msg) {
    if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg)));
  }

  // ── Upload tab ─────────────────────────────────────────────────────────────
  Future<void> _openUpload(String fileId) async {
    final messenger = ScaffoldMessenger.of(context);
    try {
      final f = await ref.read(apiClientProvider).getFile(fileId);
      if (mounted) openFile(context, ref, f);
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not open this file')));
    }
  }

  Widget _uploadTab(UploadManagerState mgr, UploadManager ctrl, List<UploadItem> ongoing, List<UploadItem> done) {
    if (mgr.items.isEmpty) {
      return _empty('cloud_upload', 'No uploads yet', 'Files you upload will appear here.');
    }
    final anyRunning = mgr.items.any((i) => i.isActive);
    final list = _upShowCompleted ? done : ongoing;
    return Column(
      children: [
        _filterRow(done.length, ongoing.length, _upShowCompleted, (v) => setState(() => _upShowCompleted = v)),
        if (!_upShowCompleted && ongoing.isNotEmpty)
          _batchRow([
            if (anyRunning)
              _batchAction('Pause All', Icons.pause_rounded, ctrl.pauseAll)
            else if (ongoing.any((i) => i.isPaused))
              _batchAction('Resume All', Icons.play_arrow_rounded, ctrl.resumeAllPaused),
            if (ongoing.any((i) => i.isFailed))
              _batchAction('Retry All', Icons.refresh_rounded, () {
                ctrl.retryAllFailed();
                _toast('Retrying failed uploads');
              }),
          ]),
        Expanded(
          child: list.isEmpty
              ? _empty(_upShowCompleted ? 'done' : 'cloud_upload', _upShowCompleted ? 'Nothing completed yet' : 'No ongoing transfers', '')
              : ListView.builder(
                  padding: const EdgeInsets.fromLTRB(16, 6, 16, 40),
                  itemCount: list.length,
                  itemBuilder: (_, i) => _TransferRow(item: list[i], ctrl: ctrl, onOpen: _openUpload),
                ),
        ),
      ],
    );
  }

  // ── Download tab ─────────────────────────────────────────────────────────────
  Future<void> _openDownload(DownloadItem item, DownloadManager ctrl) async {
    final messenger = ScaffoldMessenger.of(context);
    final err = await openDownloadedItem(item);
    if (!mounted || err == null) return;
    // Missing file → offer to remove the broken entry.
    if (err.startsWith('File not found')) {
      messenger.showSnackBar(SnackBar(
        content: Text(err),
        action: SnackBarAction(label: 'Remove', onPressed: () => ctrl.remove(item.id)),
      ));
    } else {
      messenger.showSnackBar(SnackBar(content: Text(err)));
    }
  }

  Widget _downloadTab(DownloadManagerState mgr, DownloadManager ctrl, List<DownloadItem> ongoing, List<DownloadItem> done) {
    if (mgr.items.isEmpty) {
      return _empty('download', 'No downloads yet', 'Files you save to your device appear here.');
    }
    final anyRunning = mgr.items.any((i) => i.isActive);
    final list = _dlShowCompleted ? done : ongoing;
    return Column(
      children: [
        _filterRow(done.length, ongoing.length, _dlShowCompleted, (v) => setState(() => _dlShowCompleted = v)),
        if (!_dlShowCompleted && ongoing.isNotEmpty)
          _batchRow([
            if (anyRunning)
              _batchAction('Pause All', Icons.pause_rounded, ctrl.pauseAll)
            else if (ongoing.any((i) => i.isPaused))
              _batchAction('Resume All', Icons.play_arrow_rounded, ctrl.resumeAllPaused),
            if (ongoing.any((i) => i.isFailed))
              _batchAction('Retry All', Icons.refresh_rounded, () {
                ctrl.retryAllFailed();
                _toast('Retrying failed downloads');
              }),
          ]),
        Expanded(
          child: list.isEmpty
              ? _empty(_dlShowCompleted ? 'done' : 'download', _dlShowCompleted ? 'Nothing completed yet' : 'No ongoing downloads', '')
              : ListView.builder(
                  padding: const EdgeInsets.fromLTRB(16, 6, 16, 40),
                  itemCount: list.length,
                  itemBuilder: (_, i) => _DownloadRow(item: list[i], ctrl: ctrl, onOpen: (it) => _openDownload(it, ctrl)),
                ),
        ),
      ],
    );
  }

  // ── Shared bits ──────────────────────────────────────────────────────────────
  Widget _filterRow(int doneCount, int ongoingCount, bool showCompleted, void Function(bool) onChange) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
        child: Row(
          children: [
            _FilterChip(label: 'Completed $doneCount', selected: showCompleted, onTap: () => onChange(true)),
            const SizedBox(width: 10),
            _FilterChip(label: 'Ongoing $ongoingCount', selected: !showCompleted, onTap: () => onChange(false)),
            const Spacer(),
          ],
        ),
      );

  Widget _batchRow(List<Widget> actions) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 2, 16, 4),
        child: Row(mainAxisAlignment: MainAxisAlignment.end, children: actions),
      );

  Widget _batchAction(String label, IconData icon, VoidCallback onTap) => TextButton.icon(
        onPressed: onTap,
        icon: Icon(icon, size: 18, color: AppColors.primary),
        label: Text(label, style: AppText.caption(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700)),
        style: TextButton.styleFrom(padding: const EdgeInsets.symmetric(horizontal: 8), minimumSize: Size.zero, tapTargetSize: MaterialTapTargetSize.shrinkWrap),
      );

  Widget _empty(String icon, String title, String subtitle) {
    final glyph = switch (icon) {
      'download' => Icons.download_done_rounded,
      'done' => Icons.check_circle_outline_rounded,
      _ => Icons.cloud_upload_outlined,
    };
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(glyph, size: 46, color: AppColors.textTertiary),
          const SizedBox(height: 10),
          Text(title, style: AppText.title()),
          if (subtitle.isNotEmpty) ...[
            const SizedBox(height: 2),
            Text(subtitle, style: AppText.caption(color: AppColors.textSecondary)),
          ],
        ],
      ),
    );
  }
}

class _FilterChip extends StatelessWidget {
  final String label;
  final bool selected;
  final VoidCallback onTap;
  const _FilterChip({required this.label, required this.selected, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 7),
        decoration: BoxDecoration(
          color: selected ? AppColors.primary.withValues(alpha: 0.12) : AppColors.surfacePressed,
          borderRadius: BorderRadius.circular(20),
          border: Border.all(color: selected ? AppColors.primary : AppColors.borderSubtle),
        ),
        child: Text(
          label,
          style: AppText.caption(color: selected ? AppColors.primary : AppColors.textSecondary).copyWith(fontWeight: FontWeight.w700),
        ),
      ),
    );
  }
}

(IconData, Color) fileIconFor(String name) {
  final ext = name.contains('.') ? name.split('.').last.toLowerCase() : '';
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic'].contains(ext)) return (Icons.image_rounded, const Color(0xFF3B82F6));
  if (['mp4', 'mov', 'mkv', 'avi', 'webm'].contains(ext)) return (Icons.movie_rounded, const Color(0xFF8B5CF6));
  if (['mp3', 'wav', 'm4a', 'aac'].contains(ext)) return (Icons.audiotrack_rounded, const Color(0xFFEC4899));
  if (ext == 'pdf') return (Icons.picture_as_pdf_rounded, const Color(0xFFEF4444));
  if (['zip', 'rar', '7z'].contains(ext)) return (Icons.folder_zip_rounded, const Color(0xFFF59E0B));
  if (ext == 'apk') return (Icons.android_rounded, const Color(0xFF16A34A));
  return (Icons.insert_drive_file_rounded, AppColors.textSecondary);
}

/// A single upload row: file-type icon, name, progress "sent/total" (or status),
/// live speed, and a circular control button (pause/resume/retry).
class _TransferRow extends StatelessWidget {
  final UploadItem item;
  final UploadManager ctrl;
  final void Function(String fileId)? onOpen;
  const _TransferRow({required this.item, required this.ctrl, this.onOpen});

  String get _progressText {
    switch (item.state) {
      case UploadItemState.uploading:
        return item.sizeBytes > 0 ? '${formatBytes(item.sentBytes)}/${formatBytes(item.sizeBytes)}' : '${(item.progress * 100).round()}%';
      case UploadItemState.pending:
        return 'Waiting…';
      case UploadItemState.paused:
        return item.error ?? 'Paused';
      case UploadItemState.completed:
        return item.sizeBytes > 0 ? formatBytes(item.sizeBytes) : 'Completed';
      case UploadItemState.failed:
        return item.error ?? 'Failed';
      case UploadItemState.cancelled:
        return 'Cancelled';
    }
  }

  @override
  Widget build(BuildContext context) {
    final (icon, color) = fileIconFor(item.name);
    final uploading = item.state == UploadItemState.uploading;
    final canOpen = item.isCompleted && item.fileId != null && onOpen != null;
    return _RowShell(
      icon: icon,
      color: color,
      name: item.name,
      subtitle: _progressText,
      failed: item.isFailed,
      showBar: uploading || item.state == UploadItemState.pending,
      barValue: uploading ? item.progress : null,
      speedText: uploading && item.speedBps > 0 ? '${formatBytes(item.speedBps.round())}/s' : null,
      onTap: canOpen ? () => onOpen!(item.fileId!) : null,
      control: _control(),
    );
  }

  Widget _control() {
    switch (item.state) {
      case UploadItemState.uploading:
      case UploadItemState.pending:
        return _RingButton(Icons.pause_rounded, () => ctrl.pause(item.id));
      case UploadItemState.paused:
        return _RingButton(Icons.play_arrow_rounded, () => ctrl.resume(item.id), tint: AppColors.primary);
      case UploadItemState.failed:
      case UploadItemState.cancelled:
        return _RingButton(Icons.refresh_rounded, () => ctrl.retry(item.id), tint: AppColors.primary);
      case UploadItemState.completed:
        return IconButton(
          icon: const Icon(Icons.check_circle_rounded, size: 22, color: AppColors.success),
          visualDensity: VisualDensity.compact,
          onPressed: () => ctrl.remove(item.id),
        );
    }
  }
}

/// A single download row — the download-side twin of [_TransferRow].
class _DownloadRow extends StatelessWidget {
  final DownloadItem item;
  final DownloadManager ctrl;
  final void Function(DownloadItem item) onOpen;
  const _DownloadRow({required this.item, required this.ctrl, required this.onOpen});

  String get _subtitle {
    switch (item.state) {
      case DownloadState.downloading:
        final base = item.sizeBytes > 0 ? '${formatBytes(item.receivedBytes)}/${formatBytes(item.sizeBytes)}' : '${(item.progress * 100).round()}%';
        final eta = item.etaSeconds;
        return eta != null && eta > 0 ? '$base · ${_fmtEta(eta)} left' : base;
      case DownloadState.queued:
        return 'Waiting…';
      case DownloadState.paused:
        return 'Paused';
      case DownloadState.completed:
        return item.savedPath ?? 'Saved';
      case DownloadState.failed:
        return item.error ?? 'Failed';
      case DownloadState.cancelled:
        return 'Cancelled';
    }
  }

  static String _fmtEta(int s) {
    if (s < 60) return '${s}s';
    if (s < 3600) return '${(s / 60).round()}m';
    return '${(s / 3600).round()}h';
  }

  @override
  Widget build(BuildContext context) {
    final (icon, color) = fileIconFor(item.name);
    final downloading = item.state == DownloadState.downloading;
    return _RowShell(
      icon: icon,
      color: color,
      name: item.name,
      subtitle: _subtitle,
      failed: item.isFailed,
      showBar: downloading || item.state == DownloadState.queued,
      barValue: downloading ? item.progress : null,
      speedText: downloading && item.speedBps > 0 ? '${formatBytes(item.speedBps.round())}/s' : null,
      onTap: item.isCompleted ? () => onOpen(item) : null,
      control: _control(),
    );
  }

  Widget _control() {
    switch (item.state) {
      case DownloadState.downloading:
      case DownloadState.queued:
        return _RingButton(Icons.pause_rounded, () => ctrl.pause(item.id));
      case DownloadState.paused:
        return _RingButton(Icons.play_arrow_rounded, () => ctrl.resume(item.id), tint: AppColors.primary);
      case DownloadState.failed:
      case DownloadState.cancelled:
        return _RingButton(Icons.refresh_rounded, () => ctrl.retry(item.id), tint: AppColors.primary);
      case DownloadState.completed:
        return IconButton(
          icon: const Icon(Icons.open_in_new_rounded, size: 20, color: AppColors.primary),
          visualDensity: VisualDensity.compact,
          tooltip: 'Open',
          onPressed: () => onOpen(item),
        );
    }
  }
}

/// Shared row chrome for uploads + downloads.
class _RowShell extends StatelessWidget {
  final IconData icon;
  final Color color;
  final String name;
  final String subtitle;
  final bool failed;
  final bool showBar;
  final double? barValue;
  final String? speedText;
  final VoidCallback? onTap;
  final Widget control;
  const _RowShell({
    required this.icon,
    required this.color,
    required this.name,
    required this.subtitle,
    required this.failed,
    required this.showBar,
    required this.barValue,
    required this.speedText,
    required this.onTap,
    required this.control,
  });

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(10),
        child: Row(
          children: [
            Container(
              width: 42,
              height: 42,
              decoration: BoxDecoration(color: color.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(10)),
              child: Icon(icon, size: 22, color: color),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(name, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.body().copyWith(fontWeight: FontWeight.w600)),
                  const SizedBox(height: 4),
                  if (showBar) ...[
                    ClipRRect(
                      borderRadius: BorderRadius.circular(3),
                      child: LinearProgressIndicator(
                        value: barValue,
                        minHeight: 3,
                        backgroundColor: AppColors.primary.withValues(alpha: 0.10),
                        valueColor: const AlwaysStoppedAnimation<Color>(AppColors.primary),
                      ),
                    ),
                    const SizedBox(height: 4),
                  ],
                  Text(
                    subtitle,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: AppText.caption(color: failed ? AppColors.danger : AppColors.textSecondary),
                  ),
                ],
              ),
            ),
            const SizedBox(width: 8),
            if (speedText != null)
              Padding(
                padding: const EdgeInsets.only(right: 6),
                child: Text(speedText!, style: AppText.caption(color: AppColors.textSecondary)),
              ),
            control,
          ],
        ),
      ),
    );
  }
}

/// A circular outlined control button (TeraBox pause/resume look).
class _RingButton extends StatelessWidget {
  final IconData icon;
  final VoidCallback onTap;
  final Color? tint;
  const _RingButton(this.icon, this.onTap, {this.tint});

  @override
  Widget build(BuildContext context) {
    final c = tint ?? AppColors.textSecondary;
    return GestureDetector(
      onTap: onTap,
      child: Container(
        width: 34,
        height: 34,
        decoration: BoxDecoration(shape: BoxShape.circle, border: Border.all(color: c.withValues(alpha: 0.5), width: 1.5)),
        child: Icon(icon, size: 18, color: c),
      ),
    );
  }
}
