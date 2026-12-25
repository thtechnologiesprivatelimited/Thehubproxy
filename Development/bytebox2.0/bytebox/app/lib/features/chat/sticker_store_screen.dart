import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import 'sticker_image.dart';
import 'tg_theme.dart';

/// The catalogue: every pack, with a preview row and one button to add or
/// remove it.
final stickerPacksProvider = FutureProvider.autoDispose.family<List<StickerPack>, String>(
  (ref, q) => ref.read(apiClientProvider).listStickerPacks(q: q),
);

/// Stickers the caller has through installed packs, for the picker.
final installedStickerPacksProvider = FutureProvider.autoDispose<List<InstalledStickerPack>>(
  (ref) => ref.read(apiClientProvider).listInstalledStickerPacks(),
);

/// Browse and install sticker packs.
class StickerStoreScreen extends ConsumerStatefulWidget {
  const StickerStoreScreen({super.key});

  @override
  ConsumerState<StickerStoreScreen> createState() => _StickerStoreScreenState();
}

class _StickerStoreScreenState extends ConsumerState<StickerStoreScreen> {
  final _search = TextEditingController();
  String _q = '';

  /// Packs mid-install, so the row can show progress without the whole list
  /// flashing through a loading state on every tap.
  final _busy = <String>{};

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  Future<void> _toggle(StickerPack p) async {
    if (_busy.contains(p.id)) return;
    setState(() => _busy.add(p.id));
    final api = ref.read(apiClientProvider);
    final messenger = ScaffoldMessenger.of(context);
    try {
      if (p.installed) {
        await api.uninstallStickerPack(p.id);
      } else {
        await api.installStickerPack(p.id);
      }
      // Both lists move: the catalogue's button and the picker's contents are
      // two views of the same fact.
      ref.invalidate(stickerPacksProvider(_q));
      ref.invalidate(installedStickerPacksProvider);
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(apiErrorMessage(e, fallback: 'Could not change that pack'))));
    } finally {
      if (mounted) setState(() => _busy.remove(p.id));
    }
  }

  @override
  Widget build(BuildContext context) {
    final packs = ref.watch(stickerPacksProvider(_q));
    return Scaffold(
      backgroundColor: Tg.listBg,
      appBar: AppBar(
        backgroundColor: Tg.barBg,
        surfaceTintColor: Colors.transparent,
        title: Text('Stickers and Emoji', style: tgText(18, color: Tg.title, weight: FontWeight.w600)),
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(14, 10, 14, 8),
            child: TextField(
              controller: _search,
              onChanged: (v) => setState(() => _q = v.trim()),
              style: tgText(16, color: Tg.title),
              decoration: InputDecoration(
                hintText: 'Search sticker packs',
                hintStyle: tgText(16, color: Tg.placeholder),
                prefixIcon: Icon(Icons.search_rounded, color: Tg.icon),
                filled: true,
                fillColor: Tg.fieldBg,
                contentPadding: const EdgeInsets.symmetric(vertical: 12),
                border: OutlineInputBorder(borderRadius: BorderRadius.circular(24), borderSide: BorderSide.none),
              ),
            ),
          ),
          Expanded(
            child: packs.when(
              loading: () => Center(child: CircularProgressIndicator(color: Tg.accent)),
              // Say what went wrong. "Could not load packs" is the same words
              // for no network, an expired session and a server fault, and the
              // reader can act on exactly one of those.
              error: (e, _) => Center(
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 32),
                  child: Text(
                    apiErrorMessage(e, fallback: 'Could not load packs'),
                    textAlign: TextAlign.center,
                    style: tgText(15, color: Tg.subtitle),
                  ),
                ),
              ),
              data: (list) {
                if (list.isEmpty) {
                  return Center(
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 40),
                      child: Text(
                        _q.isEmpty
                            ? 'No sticker packs yet.\nAdded packs show up here and in the picker.'
                            : 'Nothing matches "$_q".',
                        textAlign: TextAlign.center,
                        style: tgText(15, color: Tg.subtitle),
                      ),
                    ),
                  );
                }
                return ListView.separated(
                  padding: const EdgeInsets.only(bottom: 24),
                  itemCount: list.length,
                  separatorBuilder: (_, _) => Divider(height: 1, thickness: 0.6, color: Tg.separator),
                  itemBuilder: (_, i) => _PackRow(
                    pack: list[i],
                    busy: _busy.contains(list[i].id),
                    onToggle: () => _toggle(list[i]),
                  ),
                );
              },
            ),
          ),
        ],
      ),
    );
  }
}

class _PackRow extends ConsumerWidget {
  final StickerPack pack;
  final bool busy;
  final VoidCallback onToggle;
  const _PackRow({required this.pack, required this.busy, required this.onToggle});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final api = ref.read(apiClientProvider);
    return Container(
      color: Tg.listBg,
      padding: const EdgeInsets.fromLTRB(16, 14, 12, 14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(pack.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(17, color: Tg.title, weight: FontWeight.w600)),
                    const SizedBox(height: 2),
                    Text(
                      '${pack.itemCount} sticker${pack.itemCount == 1 ? '' : 's'}'
                      '${pack.author.isEmpty ? '' : ' · ${pack.author}'}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: tgText(13.5, color: Tg.subtitle),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 10),
              // Add is a filled button, Remove is plain text: adding is the
              // thing the browse screen is for, and removing should not compete
              // with it down a whole column of rows.
              busy
                  ? SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2, color: Tg.accent))
                  : pack.installed
                      ? TextButton(
                          onPressed: onToggle,
                          child: Text('Remove', style: tgText(15.5, color: Tg.accent, weight: FontWeight.w600)),
                        )
                      : FilledButton(
                          onPressed: onToggle,
                          style: FilledButton.styleFrom(
                            backgroundColor: Tg.accent,
                            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
                            padding: const EdgeInsets.symmetric(horizontal: 22, vertical: 8),
                          ),
                          child: Text('Add', style: tgText(15.5, color: Colors.white, weight: FontWeight.w600)),
                        ),
            ],
          ),
          if (pack.preview.isNotEmpty) ...[
            const SizedBox(height: 12),
            FutureBuilder<Map<String, String>>(
              future: api.authHeaders(),
              builder: (_, snap) {
                final headers = snap.data;
                return SizedBox(
                  height: 66,
                  child: Row(
                    children: [
                      for (final s in pack.preview)
                        Padding(
                          padding: const EdgeInsets.only(right: 12),
                          child: headers == null
                              ? const SizedBox(width: 66, height: 66)
                              : StickerImage(
                                  sticker: s,
                                  url: api.packStickerUrl(s.fileId),
                                  headers: headers,
                                  width: 66,
                                  height: 66,
                                ),
                        ),
                    ],
                  ),
                );
              },
            ),
          ],
        ],
      ),
    );
  }
}
