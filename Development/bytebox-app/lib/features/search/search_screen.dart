import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/analytics.dart';
import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/file_tiles.dart';
import '../files/file_actions.dart';
import '../files/file_selection.dart';

class SearchScreen extends ConsumerStatefulWidget {
  const SearchScreen({super.key});

  @override
  ConsumerState<SearchScreen> createState() => _SearchScreenState();
}

class _SearchScreenState extends ConsumerState<SearchScreen> with FileSelectionMixin {
  final _controller = TextEditingController();
  Timer? _debounce;
  String _query = '';
  String _kind = ''; // '', image, video, doc, audio
  int _dateDays = 0; // 0 = any, 1 = today, 7 = week, 30 = month
  bool _largeOnly = false;
  Future<List<FileItem>>? _future;
  List<FileItem> _results = const []; // last results, for the selection toolbar

  @override
  void onSelectionMutated() {
    super.onSelectionMutated();
    _run(); // re-run the query so the list reflects the change
  }

  static const _largeThreshold = 50 * 1024 * 1024; // 50 MB

  @override
  void initState() {
    super.initState();
    ref.read(analyticsProvider).screenOpened('search');
    _run();
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _controller.dispose();
    super.dispose();
  }

  void _run() {
    _future = ref.read(apiClientProvider).searchFiles(
          q: _query,
          kind: _kind.isEmpty ? null : _kind,
          from: _dateDays > 0 ? DateTime.now().subtract(Duration(days: _dateDays)) : null,
          minSize: _largeOnly ? _largeThreshold : null,
        );
    _future!.then((r) {
      if (mounted) setState(() => _results = r);
    }).catchError((_) {});
    setState(() {});
  }

  void _onQuery(String v) {
    _query = v.trim();
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 300), _run);
  }

  void _setKind(String k) {
    _kind = (_kind == k) ? '' : k;
    _run();
  }

  void _setDate(int days) {
    _dateDays = (_dateDays == days) ? 0 : days;
    _run();
  }

  @override
  Widget build(BuildContext context) {
    return AuroraScaffold(
      appBar: selectionMode
          ? buildSelectionToolbar(_results, const [])
          : AppBar(
        titleSpacing: 0,
        title: TextField(
          controller: _controller,
          autofocus: true,
          style: AppText.body(),
          cursorColor: AppColors.primary,
          decoration: InputDecoration(
            hintText: 'Search your files',
            hintStyle: AppText.body(color: AppColors.textTertiary),
            border: InputBorder.none,
          ),
          onChanged: _onQuery,
        ),
        actions: [
          if (_query.isNotEmpty)
            IconButton(
              icon: const Icon(Icons.close_rounded, color: AppColors.textSecondary),
              onPressed: () {
                _controller.clear();
                _onQuery('');
              },
            ),
        ],
        bottom: PreferredSize(
          preferredSize: const Size.fromHeight(50),
          child: SizedBox(
            height: 50,
            child: ListView(
              scrollDirection: Axis.horizontal,
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 10),
              children: [
                _chip('Images', _kind == 'image', () => _setKind('image')),
                _chip('Videos', _kind == 'video', () => _setKind('video')),
                _chip('Docs', _kind == 'doc', () => _setKind('doc')),
                _chip('Audio', _kind == 'audio', () => _setKind('audio')),
                const SizedBox(width: 4),
                _chip('Today', _dateDays == 1, () => _setDate(1)),
                _chip('Week', _dateDays == 7, () => _setDate(7)),
                _chip('Month', _dateDays == 30, () => _setDate(30)),
                _chip('Large', _largeOnly, () {
                  _largeOnly = !_largeOnly;
                  _run();
                }),
              ],
            ),
          ),
        ),
      ),
      body: FutureBuilder<List<FileItem>>(
        future: _future,
        builder: (context, snap) {
          if (snap.connectionState == ConnectionState.waiting) {
            return const Center(child: CircularProgressIndicator(color: AppColors.primary));
          }
          final results = snap.data ?? const <FileItem>[];
          if (results.isEmpty) {
            final filtered = _query.isNotEmpty || _kind.isNotEmpty || _dateDays > 0 || _largeOnly;
            return Center(
              child: Text(
                filtered ? 'No files match your filters' : 'Start typing to search',
                style: AppText.body(color: AppColors.textSecondary),
              ),
            );
          }
          return ListView(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 40),
            children: [
              for (final f in results)
                Padding(
                  padding: const EdgeInsets.only(bottom: 10),
                  child: FileRow(
                    file: f,
                    selectionMode: selectionMode,
                    selected: isFileSelected(f.id),
                    onTap: selectionMode ? () => toggleFile(f.id) : () => openFile(context, ref, f),
                    onMore: selectionMode ? null : () => showFileActions(context, f),
                    onLongPress: () => selectionMode ? toggleFile(f.id) : startSelectFile(f.id),
                  ),
                ),
            ],
          );
        },
      ),
    );
  }

  Widget _chip(String label, bool active, VoidCallback onTap) {
    return Padding(
      padding: const EdgeInsets.only(right: 8),
      child: Material(
        color: Colors.transparent,
        child: InkWell(
          borderRadius: BorderRadius.circular(AppRadii.chip),
          onTap: onTap,
          child: Container(
            alignment: Alignment.center,
            padding: const EdgeInsets.symmetric(horizontal: 14),
            decoration: BoxDecoration(
              color: active ? AppColors.primary : AppColors.surface,
              borderRadius: BorderRadius.circular(AppRadii.chip),
              border: Border.all(color: active ? AppColors.primary : AppColors.borderSubtle),
            ),
            child: Text(
              label,
              style: AppText.caption(color: active ? AppColors.textOnAccent : AppColors.textSecondary).copyWith(fontWeight: FontWeight.w600),
            ),
          ),
        ),
      ),
    );
  }
}
