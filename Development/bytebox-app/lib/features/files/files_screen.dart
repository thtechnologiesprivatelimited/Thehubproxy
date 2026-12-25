import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/analytics.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/glass.dart';
import '../../widgets/file_tiles.dart';
import '../notifications/notifications_screen.dart';
import '../search/search_screen.dart';
import 'file_actions.dart';
import 'file_ops_ui.dart';
import 'file_selection.dart';
import 'files_providers.dart';
import 'folder_screen.dart';

/// TeraBox-style file browser: a title with a search affordance, a row of
/// colourful category tiles with live counts, the horizontal filter-chip row,
/// then an "All files" section with folders + files filtered by the active
/// chip. Pull to refresh. Dense, white-card-on-canvas, blue-accent layout.
class FilesScreen extends ConsumerStatefulWidget {
  const FilesScreen({super.key});

  @override
  ConsumerState<FilesScreen> createState() => _FilesScreenState();
}

/// The chip taxonomy. `null` kinds == "All". The "Other" chip folds together
/// the archive + other FileKinds so nothing falls out of the browser.
enum _Filter { all, images, videos, docs, audio, apps, other }

extension on _Filter {
  String get label {
    switch (this) {
      case _Filter.all:
        return 'All';
      case _Filter.images:
        return 'Images';
      case _Filter.videos:
        return 'Videos';
      case _Filter.docs:
        return 'Docs';
      case _Filter.audio:
        return 'Audio';
      case _Filter.apps:
        return 'Apps';
      case _Filter.other:
        return 'Other';
    }
  }

  bool matches(FileKind kind) {
    switch (this) {
      case _Filter.all:
        return true;
      case _Filter.images:
        return kind == FileKind.image;
      case _Filter.videos:
        return kind == FileKind.video;
      case _Filter.docs:
        return kind == FileKind.doc;
      case _Filter.audio:
        return kind == FileKind.audio;
      case _Filter.apps:
        return kind == FileKind.app;
      case _Filter.other:
        return kind == FileKind.archive || kind == FileKind.other;
    }
  }
}

/// One colourful category: glyph, label, accent colour, and the filter it maps
/// to. Counts are computed live from the listing.
class _Category {
  final _Filter filter;
  final String label;
  final IconData icon;
  final Color color;
  const _Category(this.filter, this.label, this.icon, this.color);
}

const _categories = <_Category>[
  _Category(_Filter.images, 'Images', Icons.image_rounded, Color(0xFF2563EB)),
  _Category(_Filter.videos, 'Videos', Icons.play_circle_fill_rounded, Color(0xFF7C3AED)),
  _Category(_Filter.docs, 'Docs', Icons.description_rounded, Color(0xFFF59E0B)),
  _Category(_Filter.audio, 'Audio', Icons.music_note_rounded, Color(0xFF16A34A)),
  _Category(_Filter.apps, 'Apps', Icons.android_rounded, Color(0xFF06B6D4)),
  _Category(_Filter.other, 'Other', Icons.folder_zip_rounded, Color(0xFF64748B)),
];

enum _SortKey { date, name, size }

class _FilesScreenState extends ConsumerState<FilesScreen> with FileSelectionMixin {
  _Filter _filter = _Filter.all;
  _SortKey _sortKey = _SortKey.date;
  bool _sortAsc = false; // newest / Z-A / largest first by default
  bool _grid = false; // list (default) vs grid view

  @override
  void initState() {
    super.initState();
    ref.read(analyticsProvider).screenOpened('files');
  }

  List<FileItem> _sortFiles(List<FileItem> files) {
    final out = [...files];
    out.sort((a, b) {
      int c;
      switch (_sortKey) {
        case _SortKey.name:
          c = a.name.toLowerCase().compareTo(b.name.toLowerCase());
        case _SortKey.size:
          c = a.sizeBytes.compareTo(b.sizeBytes);
        case _SortKey.date:
          c = (a.createdAt ?? '').compareTo(b.createdAt ?? '');
      }
      return _sortAsc ? c : -c;
    });
    return out;
  }

  void _openSortSheet() {
    showModalBottomSheet<void>(
      context: context,
      backgroundColor: AppColors.surface,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(20))),
      builder: (_) => SafeArea(
        child: StatefulBuilder(
          builder: (ctx, setSheet) {
            Widget row(_SortKey k, String label, IconData icon) {
              final sel = _sortKey == k;
              return ListTile(
                leading: Icon(icon, color: sel ? AppColors.primary : AppColors.textSecondary),
                title: Text(label, style: AppText.body(color: sel ? AppColors.primary : AppColors.textPrimary)),
                trailing: sel ? Icon(_sortAsc ? Icons.arrow_upward_rounded : Icons.arrow_downward_rounded, color: AppColors.primary, size: 20) : null,
                onTap: () {
                  setState(() {
                    if (_sortKey == k) {
                      _sortAsc = !_sortAsc;
                    } else {
                      _sortKey = k;
                      _sortAsc = k == _SortKey.name; // names default A-Z, date/size default desc
                    }
                  });
                  Navigator.pop(ctx);
                },
              );
            }

            return Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                const SizedBox(height: 10),
                Text('Sort by', style: AppText.title()),
                const SizedBox(height: 6),
                row(_SortKey.date, 'Date modified', Icons.schedule_rounded),
                row(_SortKey.name, 'Name', Icons.sort_by_alpha_rounded),
                row(_SortKey.size, 'Size', Icons.data_usage_rounded),
                const SizedBox(height: 8),
              ],
            );
          },
        ),
      ),
    );
  }

  // The items currently visible under the active filter/sort — used to resolve
  // the selection and power "Select all" in the toolbar. Mirrors [_content].
  List<Folder> _visibleFolders(Listing? data) =>
      (_filter == _Filter.all) ? (data?.folders ?? const <Folder>[]) : const <Folder>[];

  List<FileItem> _visibleFiles(Listing? data) =>
      _sortFiles((data?.files ?? const <FileItem>[]).where((f) => _filter.matches(f.kind)).toList());

  @override
  Widget build(BuildContext context) {
    final listing = ref.watch(rootListingProvider);
    final unread = ref.watch(unreadCountProvider).asData?.value ?? 0;

    return Scaffold(
      backgroundColor: AppColors.canvas,
      body: SafeArea(
        bottom: false,
        child: Stack(children: [
          RefreshIndicator(
          color: AppColors.primary,
          backgroundColor: AppColors.surface,
          onRefresh: () async => ref.invalidate(rootListingProvider),
          child: CustomScrollView(
            physics: const AlwaysScrollableScrollPhysics(),
            slivers: [
              SliverToBoxAdapter(child: _header(unread)),
              SliverToBoxAdapter(child: _categoryRow(listing.asData?.value)),
              const SliverToBoxAdapter(child: SizedBox(height: 18)),
              SliverToBoxAdapter(child: _filterRow()),
              const SliverToBoxAdapter(child: SizedBox(height: 8)),
              SliverToBoxAdapter(child: _sectionHeader(listing.asData?.value)),
              listing.when(
                loading: () => const SliverToBoxAdapter(
                  child: Padding(
                    padding: EdgeInsets.only(top: 64),
                    child: Center(child: CircularProgressIndicator(color: AppColors.primary)),
                  ),
                ),
                error: (_, _) => SliverToBoxAdapter(child: _errorState()),
                data: (data) => _content(context, data),
              ),
              const SliverToBoxAdapter(child: SizedBox(height: 120)),
            ],
          ),
          ),
          if (selectionMode)
            Positioned(
              left: 0,
              right: 0,
              top: 0,
              child: buildSelectionToolbar(_visibleFiles(listing.asData?.value), _visibleFolders(listing.asData?.value)),
            ),
        ]),
      ),
    );
  }

  // ── Header ────────────────────────────────────────────────────────────────

  Widget _header(int unread) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 14, 14, 14),
      child: Row(
        children: [
          Text('Files', style: AppText.h1()),
          const Spacer(),
          _RoundIconButton(
            icon: Icons.create_new_folder_outlined,
            tooltip: 'New folder',
            onTap: () => createFolderFlow(context, ref),
          ),
          const SizedBox(width: 8),
          _RoundIconButton(
            icon: Icons.search_rounded,
            tooltip: 'Search',
            onTap: () => Navigator.of(context).push(
              MaterialPageRoute(builder: (_) => const SearchScreen()),
            ),
          ),
          const SizedBox(width: 8),
          Stack(
            clipBehavior: Clip.none,
            children: [
              _RoundIconButton(
                icon: Icons.notifications_none_rounded,
                tooltip: 'Notifications',
                onTap: () => Navigator.of(context).push(
                  MaterialPageRoute(builder: (_) => const NotificationsScreen()),
                ),
              ),
              if (unread > 0)
                Positioned(
                  right: 2,
                  top: 2,
                  child: Container(
                    padding: const EdgeInsets.all(4),
                    constraints: const BoxConstraints(minWidth: 18, minHeight: 18),
                    alignment: Alignment.center,
                    decoration: BoxDecoration(
                      color: AppColors.danger,
                      borderRadius: BorderRadius.circular(9),
                      border: Border.all(color: AppColors.surface, width: 1.5),
                    ),
                    child: Text(unread > 9 ? '9+' : '$unread', style: AppText.number(9, weight: FontWeight.w700, color: Colors.white)),
                  ),
                ),
            ],
          ),
        ],
      ),
    );
  }

  // ── Colourful category tiles with live counts ──────────────────────────────

  Widget _categoryRow(Listing? data) {
    final files = data?.files ?? const <FileItem>[];
    return SizedBox(
      height: 106,
      child: ListView.separated(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(horizontal: 16),
        itemCount: _categories.length,
        separatorBuilder: (_, _) => const SizedBox(width: 12),
        itemBuilder: (context, i) {
          final cat = _categories[i];
          final count = files.where((f) => cat.filter.matches(f.kind)).length;
          final active = _filter == cat.filter;
          return _CategoryTile(
            category: cat,
            count: count,
            active: active,
            onTap: () => setState(() => _filter = active ? _Filter.all : cat.filter),
          );
        },
      ),
    );
  }

  // ── Horizontal filter chips ────────────────────────────────────────────────

  Widget _filterRow() {
    return SizedBox(
      height: 40,
      child: ListView.separated(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(horizontal: 16),
        itemCount: _Filter.values.length,
        separatorBuilder: (_, _) => const SizedBox(width: 8),
        itemBuilder: (context, i) {
          final f = _Filter.values[i];
          final active = f == _filter;
          return _FilterChip(
            label: f.label,
            active: active,
            onTap: () => setState(() => _filter = f),
          );
        },
      ),
    );
  }

  // ── "All files" section header with sort/grid affordances ──────────────────

  Widget _sectionHeader(Listing? data) {
    final showFolders = _filter == _Filter.all;
    final folderCount = showFolders ? (data?.folders.length ?? 0) : 0;
    final fileCount = (data?.files.where((f) => _filter.matches(f.kind)).length) ?? 0;
    final total = folderCount + fileCount;
    final title = _filter == _Filter.all ? 'All files' : _filter.label;

    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 10, 12, 8),
      child: Row(
        children: [
          Text(title, style: AppText.h2()),
          const SizedBox(width: 8),
          if (data != null)
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 3),
              decoration: BoxDecoration(
                color: AppColors.bannerTint,
                borderRadius: BorderRadius.circular(999),
              ),
              child: Text(
                '$total',
                style: AppText.number(12, weight: FontWeight.w700, color: AppColors.primary),
              ),
            ),
          const Spacer(),
          _RoundIconButton(
            icon: selectionMode ? Icons.close_rounded : Icons.checklist_rounded,
            tooltip: selectionMode ? 'Done' : 'Select',
            small: true,
            onTap: () => selectionMode ? exitSelection() : enterSelectionMode(),
          ),
          const SizedBox(width: 6),
          _RoundIconButton(
            icon: Icons.swap_vert_rounded,
            tooltip: 'Sort',
            small: true,
            onTap: _openSortSheet,
          ),
          const SizedBox(width: 6),
          _RoundIconButton(
            icon: _grid ? Icons.view_agenda_rounded : Icons.grid_view_rounded,
            tooltip: _grid ? 'List view' : 'Grid view',
            small: true,
            onTap: () => setState(() => _grid = !_grid),
          ),
        ],
      ),
    );
  }

  // ── Content list ───────────────────────────────────────────────────────────

  Widget _content(BuildContext context, Listing data) {
    // Folders only show under "All" — a filtered view is purely a file list.
    final showFolders = _filter == _Filter.all;
    final folders = showFolders ? data.folders : const <Folder>[];
    final files = _sortFiles(data.files.where((f) => _filter.matches(f.kind)).toList());

    if (folders.isEmpty && files.isEmpty) {
      return SliverToBoxAdapter(child: _emptyState());
    }

    void Function() folderTap(Folder folder) => selectionMode
        ? () => toggleFolder(folder.id)
        : () => Navigator.of(context).push(
              MaterialPageRoute(builder: (_) => FolderScreen(folderId: folder.id, title: folder.name)),
            );
    void Function() fileTap(FileItem file) =>
        selectionMode ? () => toggleFile(file.id) : () => openFile(context, ref, file);

    if (_grid) {
      final tiles = <Widget>[
        for (final folder in folders)
          FolderTile(
            folder: folder,
            selectionMode: selectionMode,
            selected: isFolderSelected(folder.id),
            onTap: folderTap(folder),
            onMore: selectionMode ? null : () => showFolderActions(context, ref, folder),
            onLongPress: () => selectionMode ? toggleFolder(folder.id) : startSelectFolder(folder.id),
          ),
        for (final file in files)
          FileTile(
            file: file,
            selectionMode: selectionMode,
            selected: isFileSelected(file.id),
            onTap: fileTap(file),
            onMore: selectionMode ? null : () => showFileActions(context, file),
            onLongPress: () => selectionMode ? toggleFile(file.id) : startSelectFile(file.id),
          ),
      ];
      return SliverPadding(
        padding: const EdgeInsets.fromLTRB(16, 4, 16, 0),
        sliver: SliverGrid.count(
          crossAxisCount: 2,
          mainAxisSpacing: 10,
          crossAxisSpacing: 10,
          childAspectRatio: 0.95,
          children: tiles,
        ),
      );
    }

    final rows = <Widget>[];
    for (final folder in folders) {
      rows.add(Padding(
        padding: const EdgeInsets.only(bottom: 10),
        child: FolderRow(
          folder: folder,
          selectionMode: selectionMode,
          selected: isFolderSelected(folder.id),
          onTap: folderTap(folder),
          onMore: selectionMode ? null : () => showFolderActions(context, ref, folder),
          onLongPress: () => selectionMode ? toggleFolder(folder.id) : startSelectFolder(folder.id),
        ),
      ));
    }
    for (final file in files) {
      rows.add(Padding(
        padding: const EdgeInsets.only(bottom: 10),
        child: FileRow(
          file: file,
          selectionMode: selectionMode,
          selected: isFileSelected(file.id),
          onTap: fileTap(file),
          onMore: selectionMode ? null : () => showFileActions(context, file),
          onLongPress: () => selectionMode ? toggleFile(file.id) : startSelectFile(file.id),
        ),
      ));
    }

    return SliverPadding(
      padding: const EdgeInsets.fromLTRB(16, 4, 16, 0),
      sliver: SliverList.list(children: rows),
    );
  }

  // ── States ───────────────────────────────────────────────────────────────

  Widget _emptyState() {
    final filtered = _filter != _Filter.all;
    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 40, 20, 0),
      child: GlassCard(
        padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 40),
        child: Column(
          children: [
            Container(
              width: 64,
              height: 64,
              decoration: BoxDecoration(
                color: AppColors.bannerTint,
                borderRadius: BorderRadius.circular(20),
              ),
              child: Icon(
                filtered ? iconForKind(_filterKind()) : Icons.cloud_upload_rounded,
                size: 30,
                color: AppColors.primary,
              ),
            ),
            const SizedBox(height: 16),
            Text(filtered ? 'Nothing here yet' : 'No files yet', style: AppText.title()),
            const SizedBox(height: 6),
            Text(
              filtered
                  ? 'No ${_filter.label.toLowerCase()} in this space.'
                  : 'Upload or back up to fill your ByteBox.',
              textAlign: TextAlign.center,
              style: AppText.body(color: AppColors.textSecondary),
            ),
          ],
        ),
      ),
    );
  }

  Widget _errorState() {
    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 40, 20, 0),
      child: GlassCard(
        padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 36),
        child: Column(
          children: [
            const Icon(Icons.wifi_off_rounded, size: 34, color: AppColors.textTertiary),
            const SizedBox(height: 12),
            Text('Could not load your files', style: AppText.title()),
            const SizedBox(height: 6),
            Text(
              'Pull down to try again.',
              style: AppText.body(color: AppColors.textSecondary),
            ),
          ],
        ),
      ),
    );
  }

  FileKind _filterKind() {
    switch (_filter) {
      case _Filter.images:
        return FileKind.image;
      case _Filter.videos:
        return FileKind.video;
      case _Filter.docs:
        return FileKind.doc;
      case _Filter.audio:
        return FileKind.audio;
      case _Filter.apps:
        return FileKind.app;
      case _Filter.other:
        return FileKind.archive;
      case _Filter.all:
        return FileKind.other;
    }
  }
}

// ── Reusable bits ───────────────────────────────────────────────────────────

class _CategoryTile extends StatelessWidget {
  final _Category category;
  final int count;
  final bool active;
  final VoidCallback onTap;
  const _CategoryTile({
    required this.category,
    required this.count,
    required this.active,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Colors.transparent,
      child: InkWell(
        borderRadius: BorderRadius.circular(AppRadii.card),
        onTap: onTap,
        child: AnimatedContainer(
          duration: AppDur.micro,
          curve: Curves.easeOut,
          width: 92,
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 12),
          decoration: BoxDecoration(
            color: AppColors.surface,
            borderRadius: BorderRadius.circular(AppRadii.card),
            border: Border.all(
              color: active ? category.color : AppColors.borderSubtle,
              width: active ? 1.5 : 1,
            ),
            boxShadow: const [cardShadow],
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Container(
                width: 36,
                height: 36,
                decoration: BoxDecoration(
                  color: category.color.withValues(alpha: 0.12),
                  borderRadius: BorderRadius.circular(11),
                ),
                child: Icon(category.icon, color: category.color, size: 20),
              ),
              const SizedBox(height: 10),
              Text(
                category.label,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: AppText.caption(color: AppColors.textPrimary)
                    .copyWith(fontWeight: FontWeight.w700),
              ),
              const SizedBox(height: 1),
              Text(
                count == 1 ? '1 item' : '$count items',
                style: AppText.tabular(AppText.caption(color: AppColors.textTertiary)),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _FilterChip extends StatelessWidget {
  final String label;
  final bool active;
  final VoidCallback onTap;
  const _FilterChip({required this.label, required this.active, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Colors.transparent,
      child: InkWell(
        borderRadius: BorderRadius.circular(AppRadii.chip),
        onTap: onTap,
        child: AnimatedContainer(
          duration: AppDur.micro,
          curve: Curves.easeOut,
          padding: const EdgeInsets.symmetric(horizontal: 16),
          alignment: Alignment.center,
          decoration: BoxDecoration(
            color: active ? AppColors.primary : AppColors.surface,
            borderRadius: BorderRadius.circular(AppRadii.chip),
            border: Border.all(color: active ? AppColors.primary : AppColors.borderSubtle, width: 1),
            boxShadow: active ? null : const [cardShadow],
          ),
          child: Text(
            label,
            style: AppText.caption(
              color: active ? AppColors.textOnAccent : AppColors.textSecondary,
            ).copyWith(fontWeight: FontWeight.w700),
          ),
        ),
      ),
    );
  }
}

class _RoundIconButton extends StatelessWidget {
  final IconData icon;
  final String tooltip;
  final VoidCallback onTap;
  final bool small;
  const _RoundIconButton({
    required this.icon,
    required this.tooltip,
    required this.onTap,
    this.small = false,
  });

  @override
  Widget build(BuildContext context) {
    final dim = small ? 36.0 : 42.0;
    return Tooltip(
      message: tooltip,
      child: Material(
        color: Colors.transparent,
        child: InkWell(
          borderRadius: BorderRadius.circular(dim / 2),
          onTap: onTap,
          child: Container(
            width: dim,
            height: dim,
            decoration: BoxDecoration(
              color: AppColors.surface,
              shape: BoxShape.circle,
              border: Border.all(color: AppColors.borderSubtle, width: 1),
              boxShadow: const [cardShadow],
            ),
            child: Icon(icon, size: small ? 19 : 21, color: AppColors.textSecondary),
          ),
        ),
      ),
    );
  }
}
