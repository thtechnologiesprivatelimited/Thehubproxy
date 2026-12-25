import 'dart:io';

import 'package:flutter/material.dart';
import 'dart:async';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/env.dart';
import 'package:image_picker/image_picker.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../widgets/confirm_delete.dart';
import 'giphy.dart';
import 'sticker_image.dart';
import 'sticker_store_screen.dart';
import 'tg_theme.dart';

/// The caller's sticker pack. Kept in a provider so the picker does not refetch
/// every time it opens, and so adding one updates any sheet already on screen.
final stickersProvider = FutureProvider.autoDispose<List<StickerItem>>(
  (ref) => ref.read(apiClientProvider).listStickers(),
);

/// Sticker picker. Returns the chosen sticker's file id, or null if dismissed.
///
/// Personal stickers only for now: sending authorizes by file ownership, so a
/// sticker the user uploaded is sendable with no change to that rule, while a
/// shared pack would need an ownership exemption and a moderation story for
/// whatever people upload.
/// What the reader picked: an emoji to type, a sticker to send, or the URL of
/// a GIF to fetch and send.
typedef EmojiOrSticker = ({String? emoji, String? fileId, String? gifUrl});

/// Emoji and stickers behind one button.
///
/// They were two adjacent icons doing the same job — "put something that isn't
/// words into this message" — so the composer spent two slots asking the reader
/// to know which drawer a smiley lives in before they could look for one.
Future<EmojiOrSticker?> showEmojiStickerSheet(BuildContext context) =>
    showModalBottomSheet<EmojiOrSticker>(
      context: context,
      backgroundColor: Tg.barBg,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(18))),
      builder: (_) => const _StickerSheet(),
    );

/// A plain grid of the emoji the composer offers.
const _emojis = [
  '😀', '😁', '😂', '🤣', '😊', '😍', '😘', '😎',
  '🤩', '🥳', '🤔', '😐', '😴', '😢', '😭', '😡',
  '👍', '👎', '👏', '🙏', '💪', '🤝', '✌️', '👌',
  '❤️', '🧡', '💛', '💚', '💙', '💜', '🔥', '✨',
  '🎉', '🎁', '⚡', '🌟', '☀️', '🌈', '☕', '🍕',
];

class _StickerSheet extends ConsumerStatefulWidget {
  const _StickerSheet();

  @override
  ConsumerState<_StickerSheet> createState() => _StickerSheetState();
}

class _StickerSheetState extends ConsumerState<_StickerSheet> {
  bool _busy = false;

  /// 0 emoji · 1 stickers · 2 GIFs. A bool cannot hold three.
  int _tab = 0;
  bool get _stickers => _tab == 1;

  /// Picks an image, uploads it, and marks it a sticker.
  ///
  /// Two steps rather than one because the upload already exists and does the
  /// hard parts — dedup, quota, progress — so a sticker is just a flag on a
  /// file the user now owns.
  Future<void> _add() async {
    setState(() => _busy = true);
    final messenger = ScaffoldMessenger.of(context);
    try {
      final picked = await ImagePicker().pickImage(
        source: ImageSource.gallery,
        // Telegram's sticker side is 512px. Matching it keeps packs small and
        // means a sticker never arrives as a multi-megabyte photo.
        maxWidth: 512,
        maxHeight: 512,
        imageQuality: 90,
      );
      if (picked == null) return;
      final api = ref.read(apiClientProvider);
      final file = await api.uploadFile(file: File(picked.path));
      await api.addSticker(file.id);
      ref.invalidate(stickersProvider);
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(apiErrorMessage(e, fallback: 'Could not add that sticker'))));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _remove(StickerItem s) async {
    final messenger = ScaffoldMessenger.of(context);
    // A long-press is easy to trigger while scrolling a grid, so removal asks
    // first. Stickers already sent stay in their conversations either way.
    final ok = await confirmDelete(
      context,
      title: 'Remove sticker?',
      message: 'It will be taken out of your sticker pack.',
      confirmLabel: 'Remove',
    );
    if (!ok) return;
    try {
      await ref.read(apiClientProvider).deleteSticker(s.id);
      ref.invalidate(stickersProvider);
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(apiErrorMessage(e, fallback: 'Could not remove that sticker'))));
    }
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(stickersProvider);
    final packs = ref.watch(installedStickerPacksProvider).asData?.value ?? const <InstalledStickerPack>[];
    return SafeArea(
      child: SizedBox(
        height: 380,
        child: Column(children: [
          const SizedBox(height: 10),
          Container(width: 38, height: 4, decoration: BoxDecoration(color: Tg.separator, borderRadius: BorderRadius.circular(2))),
          Padding(
            padding: const EdgeInsets.fromLTRB(14, 12, 8, 4),
            child: Row(children: [
              _Tab(label: 'Emoji', on: _tab == 0, onTap: () => setState(() => _tab = 0)),
              const SizedBox(width: 6),
              _Tab(label: 'Stickers', on: _tab == 1, onTap: () => setState(() => _tab = 1)),
              // The GIF tab only exists in a build that carries a GIPHY key.
              // A tab that can only ever show an error is worse than no tab.
              if (Env.giphyEnabled) ...[
                const SizedBox(width: 6),
                _Tab(label: 'GIFs', on: _tab == 2, onTap: () => setState(() => _tab = 2)),
              ],
              const Spacer(),
              // Adding only means anything on the sticker side.
              if (_stickers) ...[
                IconButton(
                  tooltip: 'Sticker packs',
                  onPressed: () => Navigator.of(context)
                      .push(MaterialPageRoute(builder: (_) => const StickerStoreScreen()))
                      .then((_) => ref.invalidate(installedStickerPacksProvider)),
                  icon: Icon(Icons.storefront_outlined, size: 21, color: Tg.accent),
                ),
                TextButton.icon(
                  onPressed: _busy ? null : _add,
                  icon: _busy
                      ? const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2))
                      : Icon(Icons.add_rounded, size: 20, color: Tg.accent),
                  label: Text('Add', style: tgText(15.5, color: Tg.accent, weight: FontWeight.w600)),
                ),
              ],
            ]),
          ),
          if (_tab == 2)
            Expanded(
              child: _GifTab(
                onPick: (url) => Navigator.of(context).pop((emoji: null, fileId: null, gifUrl: url)),
              ),
            )
          else if (_tab == 0)
            Expanded(
              child: GridView.count(
                crossAxisCount: 8,
                padding: const EdgeInsets.fromLTRB(12, 4, 12, 12),
                children: _emojis
                    .map((e) => InkWell(
                          onTap: () => Navigator.of(context).pop((emoji: e, fileId: null, gifUrl: null)),
                          child: Center(child: Text(e, style: const TextStyle(fontSize: 26))),
                        ))
                    .toList(),
              ),
            )
          else
          Expanded(
            child: async.when(
              loading: () => Center(child: CircularProgressIndicator(color: Tg.accent)),
              error: (_, _) => Center(child: Text('Could not load stickers', style: tgText(15, color: Tg.subtitle))),
              data: (items) {
                if (items.isEmpty && packs.isEmpty) {
                  return Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 40),
                    child: Center(
                      child: Text(
                        'No stickers yet.\nTap the shop for packs, or Add to turn any picture into one.',
                        textAlign: TextAlign.center,
                        style: tgText(15, color: Tg.subtitle),
                      ),
                    ),
                  );
                }
                // Installed packs sit above the personal drawer, each under its
                // own heading — a pack you chose by name should still be
                // findable by that name once it is in the picker.
                if (packs.isNotEmpty) {
                  return _PackedStickerList(packs: packs, mine: items, onRemoveMine: _remove);
                }
                final api = ref.read(apiClientProvider);
                return FutureBuilder<Map<String, String>>(
                  future: api.authHeaders(),
                  builder: (context, snap) {
                    final headers = snap.data;
                    if (headers == null) return const SizedBox.shrink();
                    return GridView.builder(
                      padding: const EdgeInsets.fromLTRB(12, 4, 12, 12),
                      gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
                        crossAxisCount: 4,
                        mainAxisSpacing: 8,
                        crossAxisSpacing: 8,
                      ),
                      itemCount: items.length,
                      itemBuilder: (_, i) {
                        final s = items[i];
                        return GestureDetector(
                          onTap: () => Navigator.of(context).pop((emoji: null, fileId: s.fileId, gifUrl: null)),
                          // Long-press to remove: a delete affordance on every
                          // cell would crowd a grid whose whole job is tapping.
                          onLongPress: () => _remove(s),
                          child: StickerImage(
                            sticker: s,
                            url: api.fileContentUrl(s.fileId),
                            headers: headers,
                          ),
                        );
                      },
                    );
                  },
                );
              },
            ),
          ),
          if (_tab == 1)
            Padding(
              padding: const EdgeInsets.only(bottom: 6),
              child: Text('Long-press a sticker to remove it', style: tgText(12.5, color: Tg.subtitle)),
            ),
        ]),
      ),
    );
  }
}

/// One segment of the sheet's Emoji / Stickers switch.
class _Tab extends StatelessWidget {
  final String label;
  final bool on;
  final VoidCallback onTap;
  const _Tab({required this.label, required this.on, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      behavior: HitTestBehavior.opaque,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 7),
        decoration: BoxDecoration(
          color: on ? Tg.accent.withValues(alpha: 0.12) : Colors.transparent,
          borderRadius: BorderRadius.circular(16),
        ),
        child: Text(
          label,
          style: tgText(15.5, color: on ? Tg.accent : Tg.subtitle, weight: FontWeight.w600),
        ),
      ),
    );
  }
}

/// The picker's contents once packs are involved: each installed pack under its
/// title, then the caller's own stickers last.
class _PackedStickerList extends ConsumerWidget {
  final List<InstalledStickerPack> packs;
  final List<StickerItem> mine;
  final Future<void> Function(StickerItem) onRemoveMine;
  const _PackedStickerList({required this.packs, required this.mine, required this.onRemoveMine});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final api = ref.read(apiClientProvider);
    return FutureBuilder<Map<String, String>>(
      future: api.authHeaders(),
      builder: (context, snap) {
        final headers = snap.data;
        if (headers == null) return const SizedBox.shrink();
        final sections = <(String, List<StickerItem>, bool)>[
          for (final p in packs) (p.title, p.stickers, false),
          if (mine.isNotEmpty) ('My stickers', mine, true),
        ];
        return ListView.builder(
          padding: const EdgeInsets.fromLTRB(12, 4, 12, 12),
          itemCount: sections.length,
          itemBuilder: (_, i) {
            final (title, list, mineSection) = sections[i];
            return Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Padding(
                  padding: EdgeInsets.only(top: i == 0 ? 0 : 14, bottom: 6),
                  child: Text(title.toUpperCase(),
                      style: tgText(11.5, color: Tg.subtitle, weight: FontWeight.w700, letterSpacing: 0.6)),
                ),
                GridView.builder(
                  shrinkWrap: true,
                  physics: const NeverScrollableScrollPhysics(),
                  gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
                    crossAxisCount: 4,
                    mainAxisSpacing: 8,
                    crossAxisSpacing: 8,
                  ),
                  itemCount: list.length,
                  itemBuilder: (_, j) {
                    final s = list[j];
                    return GestureDetector(
                      onTap: () => Navigator.of(context).pop((emoji: null, fileId: s.fileId, gifUrl: null)),
                      // Only your own stickers can be taken away here. A pack
                      // is removed as a pack, in the shop.
                      onLongPress: mineSection ? () => onRemoveMine(s) : null,
                      child: StickerImage(
                        sticker: s,
                        // Your own stickers come from your vault; pack stickers
                        // belong to the system account and have their own route.
                        // One URL for both would 404 half the picker.
                        url: mineSection ? api.fileContentUrl(s.fileId) : api.packStickerUrl(s.fileId),
                        headers: headers,
                      ),
                    );
                  },
                ),
              ],
            );
          },
        );
      },
    );
  }
}

/// The GIF tab: trending by default, search on demand, GIPHY credited.
///
/// The attribution is not decoration. GIPHY's terms require visible credit
/// wherever their results are shown, so it renders with the grid rather than
/// being something to remember at review time.
class _GifTab extends StatefulWidget {
  final ValueChanged<String> onPick;
  const _GifTab({required this.onPick});

  @override
  State<_GifTab> createState() => _GifTabState();
}

class _GifTabState extends State<_GifTab> {
  final _giphy = Giphy();
  final _search = TextEditingController();
  Timer? _debounce;
  Future<List<GiphyGif>>? _results;

  @override
  void initState() {
    super.initState();
    _results = _giphy.search('');
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _search.dispose();
    super.dispose();
  }

  /// Typing fires one request when the reader stops, not one per keystroke —
  /// GIPHY rate-limits per key, and a shared key is a shared budget.
  void _onQuery(String q) {
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 350), () {
      if (mounted) setState(() => _results = _giphy.search(q));
    });
  }

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 0, 12, 8),
          child: TextField(
            controller: _search,
            onChanged: _onQuery,
            style: tgText(15.5, color: Tg.title),
            decoration: InputDecoration(
              isDense: true,
              hintText: 'Search GIPHY',
              hintStyle: tgText(15.5, color: Tg.placeholder),
              prefixIcon: Icon(Icons.search_rounded, size: 20, color: Tg.icon),
              filled: true,
              fillColor: Tg.fieldBg,
              contentPadding: const EdgeInsets.symmetric(vertical: 10),
              border: OutlineInputBorder(borderRadius: BorderRadius.circular(20), borderSide: BorderSide.none),
            ),
          ),
        ),
        Expanded(
          child: FutureBuilder<List<GiphyGif>>(
            future: _results,
            builder: (_, snap) {
              if (snap.connectionState != ConnectionState.done) {
                return Center(child: CircularProgressIndicator(color: Tg.accent));
              }
              if (snap.hasError) {
                return Center(
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 32),
                    child: Text(
                      snap.error is GiphyNotConfigured
                          ? 'This build has no GIPHY key.'
                          : 'Could not reach GIPHY.',
                      textAlign: TextAlign.center,
                      style: tgText(15, color: Tg.subtitle),
                    ),
                  ),
                );
              }
              final gifs = snap.data ?? const <GiphyGif>[];
              if (gifs.isEmpty) {
                return Center(child: Text('Nothing found', style: tgText(15, color: Tg.subtitle)));
              }
              return GridView.builder(
                padding: const EdgeInsets.fromLTRB(12, 0, 12, 8),
                gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
                  crossAxisCount: 3,
                  mainAxisSpacing: 6,
                  crossAxisSpacing: 6,
                ),
                itemCount: gifs.length,
                itemBuilder: (_, i) {
                  final g = gifs[i];
                  return GestureDetector(
                    onTap: () => widget.onPick(g.fullUrl),
                    child: ClipRRect(
                      borderRadius: BorderRadius.circular(8),
                      child: CachedNetworkImage(
                        imageUrl: g.previewUrl,
                        fit: BoxFit.cover,
                        placeholder: (_, _) => Container(color: Tg.separator.withValues(alpha: 0.4)),
                        errorWidget: (_, _, _) => Container(color: Tg.separator.withValues(alpha: 0.4)),
                      ),
                    ),
                  );
                },
              );
            },
          ),
        ),
        Padding(
          padding: const EdgeInsets.only(bottom: 6),
          child: Text('Powered by GIPHY', style: tgText(12, color: Tg.subtitle, weight: FontWeight.w600)),
        ),
      ],
    );
  }
}
