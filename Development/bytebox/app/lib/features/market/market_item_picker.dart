import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/buttons.dart';
import '../../widgets/file_tiles.dart';
import '../../widgets/glass.dart';

/// What the seller chose to list: exactly one of [fileId] / [folderId] is set.
class MarketPick {
  final String? fileId;
  final String? folderId;
  final String name;
  final String kind;
  final int sizeBytes;
  const MarketPick({
    this.fileId,
    this.folderId,
    required this.name,
    required this.kind,
    this.sizeBytes = 0,
  });
}

/// Opens the browse-and-pick sheet over the user's ByteBox. Returns the picked
/// file or folder, or null if dismissed. Only 'ready' files are pickable —
/// selling a half-uploaded blob would deliver a broken copy.
Future<MarketPick?> pickMarketItem(BuildContext context, WidgetRef ref) {
  return showModalBottomSheet<MarketPick>(
    context: context,
    isScrollControlled: true,
    backgroundColor: Colors.transparent,
    builder: (_) => const _MarketItemPicker(),
  );
}

class _MarketItemPicker extends ConsumerStatefulWidget {
  const _MarketItemPicker();

  @override
  ConsumerState<_MarketItemPicker> createState() => _MarketItemPickerState();
}

class _MarketItemPickerState extends ConsumerState<_MarketItemPicker> {
  /// Breadcrumbs down from the root: (folderId, title). Root id is null.
  final List<(String?, String)> _stack = [(null, 'My ByteBox')];
  late Future<Listing> _future;

  String? get _currentId => _stack.last.$1;
  String get _currentTitle => _stack.last.$2;

  @override
  void initState() {
    super.initState();
    _load();
  }

  void _load() => _future = ref.read(apiClientProvider).browse(folderId: _currentId);

  void _enter(Folder f) => setState(() {
        _stack.add((f.id, f.name));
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
    final atRoot = _stack.length == 1;
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.of(context).viewInsets.bottom),
      child: Container(
        height: MediaQuery.of(context).size.height * 0.66,
        decoration: BoxDecoration(
          color: AppColors.surface,
          borderRadius: const BorderRadius.vertical(top: Radius.circular(AppRadii.sheet)),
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
                if (atRoot)
                  const SizedBox(width: 8)
                else
                  IconButton(onPressed: _up, icon: Icon(Icons.arrow_back_rounded, color: AppColors.textPrimary)),
                Expanded(
                  child: Text(_currentTitle, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.title()),
                ),
              ],
            ),
            const SizedBox(height: 8),
            Expanded(
              child: FutureBuilder<Listing>(
                future: _future,
                builder: (context, snap) {
                  if (snap.connectionState == ConnectionState.waiting) {
                    return Center(child: CircularProgressIndicator(color: AppColors.primary));
                  }
                  if (snap.hasError) {
                    return Center(
                      child: Text('Could not load this folder', style: AppText.caption(color: AppColors.textTertiary)),
                    );
                  }
                  final folders = snap.data?.folders ?? const <Folder>[];
                  final files = snap.data?.files ?? const <FileItem>[];
                  if (folders.isEmpty && files.isEmpty) {
                    return Center(
                      child: Text('Nothing in this folder yet', style: AppText.caption(color: AppColors.textTertiary)),
                    );
                  }
                  return ListView(
                    children: [
                      for (final f in folders)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 8),
                          child: SolidCard(
                            onTap: () => _enter(f),
                            padding: const EdgeInsets.all(12),
                            child: Row(
                              children: [
                                const AuroraIconTile(icon: Icons.folder_rounded),
                                const SizedBox(width: 12),
                                Expanded(
                                  child: Text(f.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.title()),
                                ),
                                Icon(Icons.chevron_right_rounded, color: AppColors.textTertiary),
                              ],
                            ),
                          ),
                        ),
                      for (final f in files)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 8),
                          child: _PickableFileRow(
                            file: f,
                            onPick: () => Navigator.pop(
                              context,
                              MarketPick(fileId: f.id, name: f.name, kind: f.kind.name, sizeBytes: f.sizeBytes),
                            ),
                          ),
                        ),
                    ],
                  );
                },
              ),
            ),
            const SizedBox(height: 10),
            Text(
              'Pick a file, or open a folder and sell the whole thing.',
              textAlign: TextAlign.center,
              style: AppText.caption(color: AppColors.textTertiary),
            ),
            const SizedBox(height: 8),
            SizedBox(
              width: double.infinity,
              child: GradientButton(
                label: 'Sell this folder',
                icon: Icons.storefront_rounded,
                height: 46,
                // The root is the whole account — not a sellable unit.
                onPressed: atRoot
                    ? null
                    : () => Navigator.pop(
                          context,
                          MarketPick(folderId: _currentId, name: _currentTitle, kind: 'folder'),
                        ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// A file row: pickable when 'ready', dimmed and inert while still uploading.
class _PickableFileRow extends StatelessWidget {
  final FileItem file;
  final VoidCallback onPick;
  const _PickableFileRow({required this.file, required this.onPick});

  @override
  Widget build(BuildContext context) {
    final ready = file.status == 'ready';
    return Opacity(
      opacity: ready ? 1 : 0.45,
      child: SolidCard(
        onTap: ready ? onPick : null,
        padding: const EdgeInsets.all(12),
        child: Row(
          children: [
            AuroraIconTile(icon: iconForKind(file.kind)),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    file.name,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: AppText.body().copyWith(fontWeight: FontWeight.w600),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    ready ? formatBytes(file.sizeBytes) : 'still uploading',
                    style: AppText.tabular(AppText.caption(color: AppColors.textTertiary)),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
