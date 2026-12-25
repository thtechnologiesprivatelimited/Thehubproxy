import 'dart:async';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../ads/ads_manager.dart';
import '../../core/api_client.dart';
import '../../core/models.dart';
import '../upload/upload_manager_screen.dart' show fileIconFor;
import 'album_grid.dart' show VideoPoster, videoDurationBadge, videoPlayBadge, videoPosterFallback;
import 'attachment_open.dart';
import 'tg_theme.dart';

/// Telegram-style shared-content section for a profile page: pill tabs
/// (Media · Files · Links · Music · Polls) over the matching bucket. Tabs with
/// no content are hidden; the whole section disappears when nothing was ever
/// shared. Scope-agnostic: the channel profile feeds it `/channels/{id}/shared`
/// and the group profile `/conversations/{id}/shared` via [load]/[fileUrl]/
/// [posterUrl].
class SharedMediaTabs extends ConsumerStatefulWidget {
  final Future<List<Map<String, dynamic>>> Function(String type) load;
  final String Function(String fileId) fileUrl;

  /// Video poster endpoint for this scope. Videos have no renderable bytes of
  /// their own here, so the grid needs the transcode worker's poster frame —
  /// without it every video tile is a blank placeholder.
  final String Function(String fileId) posterUrl;
  final Map<String, String> headers;

  /// Route video taps through the rewarded opt-in gate. Channel profiles set
  /// this (their post feed gates too, and the media grid must not be the
  /// bypass); group/DM profiles never do.
  final bool gateVideos;
  const SharedMediaTabs({super.key, required this.load, required this.fileUrl, required this.posterUrl, required this.headers, this.gateVideos = false});

  @override
  ConsumerState<SharedMediaTabs> createState() => _SharedMediaTabsState();
}

class _SharedMediaTabsState extends ConsumerState<SharedMediaTabs> {
  static const _tabs = [
    ('media', 'Media'),
    ('files', 'Files'),
    ('links', 'Links'),
    ('audio', 'Music'),
    ('polls', 'Polls'),
  ];

  final _buckets = <String, List<Map<String, dynamic>>>{};
  bool _loading = true;
  String _selected = 'media';

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    // One probe per bucket, in parallel — failures count as empty.
    final results = await Future.wait(_tabs.map((t) async {
      try {
        return await widget.load(t.$1);
      } catch (_) {
        return const <Map<String, dynamic>>[];
      }
    }));
    if (!mounted) return;
    setState(() {
      for (var i = 0; i < _tabs.length; i++) {
        _buckets[_tabs[i].$1] = results[i];
      }
      _loading = false;
      final first = _tabs.where((t) => (_buckets[t.$1] ?? const []).isNotEmpty).firstOrNull;
      if (first != null) _selected = first.$1;
    });
  }

  List<(String, String)> get _visibleTabs => _tabs.where((t) => (_buckets[t.$1] ?? const []).isNotEmpty).toList();

  @override
  Widget build(BuildContext context) {
    if (_loading) {
      return Padding(
        padding: EdgeInsets.all(24),
        child: Center(child: SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2, color: Tg.accent))),
      );
    }
    final tabs = _visibleTabs;
    if (tabs.isEmpty) return const SizedBox.shrink();
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      // Pill tab bar, centred like the reference.
      SizedBox(
        height: 44,
        child: ListView(
          scrollDirection: Axis.horizontal,
          shrinkWrap: true,
          padding: const EdgeInsets.symmetric(horizontal: 16),
          children: [
            for (final t in tabs)
              Padding(
                padding: const EdgeInsets.only(right: 8),
                child: ChoiceChip(
                  label: Text(t.$2,
                      style: tgText(15, color: _selected == t.$1 ? Tg.accent : Tg.subtitle, weight: FontWeight.w600, letterSpacing: 0)),
                  selected: _selected == t.$1,
                  onSelected: (_) => setState(() => _selected = t.$1),
                  selectedColor: Tg.accent.withValues(alpha: 0.12),
                  backgroundColor: Colors.white,
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(22), side: BorderSide(color: _selected == t.$1 ? Tg.accent.withValues(alpha: 0.35) : Colors.black12)),
                  showCheckmark: false,
                ),
              ),
          ],
        ),
      ),
      const SizedBox(height: 6),
      _content(),
      const SizedBox(height: 8),
    ]);
  }

  Widget _content() {
    final items = _buckets[_selected] ?? const [];
    switch (_selected) {
      case 'media':
        return _mediaGrid(items);
      case 'links':
        return _linkList(items);
      case 'polls':
        return _pollList(items);
      default: // files | audio
        return _fileList(items);
    }
  }

  Attachment _att(Map<String, dynamic> item) => Attachment.fromJson((item['attachment'] as Map).cast<String, dynamic>());

  void _open(Attachment att) {
    if (widget.gateVideos && att.kind == FileKind.video) {
      unawaited(AdsManager.instance.showVideoPreroll(
        placement: 'channel_media_preroll',
        onReady: () {
          if (!mounted) return;
          unawaited(openAttachment(context, url: widget.fileUrl(att.id), headers: widget.headers, att: att));
        },
      ));
      return;
    }
    unawaited(openAttachment(context, url: widget.fileUrl(att.id), headers: widget.headers, att: att));
  }

  /// Matches the card radius used by the rows this grid sits under.
  static const double _tileRadius = 14;

  Widget _mediaGrid(List<Map<String, dynamic>> items) {
    return GridView.builder(
      shrinkWrap: true,
      physics: const NeverScrollableScrollPhysics(),
      // Inset to match the filter chips above and the rows above those. At
      // horizontal 2 with 2px gutters the grid ran to both screen edges as a
      // slab of hard-cornered squares, while every other surface on the screen
      // was a rounded card with room around it.
      padding: const EdgeInsets.fromLTRB(16, 4, 16, 4),
      gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(crossAxisCount: 3, crossAxisSpacing: 8, mainAxisSpacing: 8),
      itemCount: items.length,
      itemBuilder: (_, i) {
        final att = _att(items[i]);
        return GestureDetector(
          onTap: () => _open(att),
          child: ClipRRect(
            borderRadius: BorderRadius.circular(_tileRadius),
            child: att.kind == FileKind.image
              ? CachedNetworkImage(
                  imageUrl: widget.fileUrl(att.id),
                  httpHeaders: widget.headers,
                  fit: BoxFit.cover,
                  placeholder: (_, _) => Container(color: Colors.black12),
                  errorWidget: (_, _, _) => Container(color: Colors.black12, child: const Icon(Icons.broken_image_outlined, color: Colors.white54)),
                )
              : att.kind == FileKind.video
                  // Same poster the chat bubbles and the channel feed use.
                  // VideoPoster resolves auth headers before it fires and
                  // retries while the transcode worker is still producing the
                  // frame, so a fresh upload fills in instead of staying blank.
                  ? Stack(
                      alignment: Alignment.center,
                      children: [
                        Positioned.fill(
                          child: VideoPoster(
                            url: widget.posterUrl(att.id),
                            directUrl: att.posterUrl,
                            api: ref.read(apiClientProvider),
                            fallback: videoPosterFallback(iconSize: 30),
                          ),
                        ),
                        videoPlayBadge(diameter: 34),
                        Positioned(right: 3, bottom: 3, child: videoDurationBadge(att.durationLabel, fontSize: 10)),
                      ],
                    )
                  : Container(
                      color: const Color(0xFF20242B),
                      child: const Center(child: Icon(Icons.play_circle_fill_rounded, color: Colors.white70, size: 34)),
                    ),
          ),
        );
      },
    );
  }

  Widget _fileList(List<Map<String, dynamic>> items) {
    return Column(children: [
      for (final item in items)
        Builder(builder: (context) {
          final att = _att(item);
          final (icon, color) = fileIconFor(att.name);
          return ListTile(
            dense: true,
            onTap: () => _open(att),
            leading: Container(
              width: 40,
              height: 40,
              decoration: BoxDecoration(color: color.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(10)),
              child: Icon(icon, color: color, size: 21),
            ),
            title: Text(att.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(15, color: Tg.title, weight: FontWeight.w500, letterSpacing: 0)),
            subtitle: Text('${formatBytes(att.sizeBytes)} · ${_date(item['created_at'] as String?)}',
                style: tgText(12.5, color: Tg.subtitle, letterSpacing: 0)),
          );
        }),
    ]);
  }

  Widget _linkList(List<Map<String, dynamic>> items) {
    return Column(children: [
      for (final item in items) _linkRow(item),
    ]);
  }

  Widget _linkRow(Map<String, dynamic> item) {
    final body = (item['body'] as String?) ?? '';
    final url = RegExp(r'https?://\S+').firstMatch(body)?.group(0) ?? '';
    final host = Uri.tryParse(url)?.host.replaceFirst('www.', '') ?? '';
    final title = body.split('\n').first.trim();
    return ListTile(
      onTap: url.isEmpty ? null : () => launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication),
      leading: Container(
        width: 44,
        height: 44,
        decoration: BoxDecoration(color: Tg.searchBg, borderRadius: BorderRadius.circular(10)),
        child: Center(
          child: Text((host.isNotEmpty ? host[0] : '#').toUpperCase(), style: tgText(20, color: Tg.subtitle, weight: FontWeight.w600)),
        ),
      ),
      title: Text(title.isEmpty ? url : title, maxLines: 2, overflow: TextOverflow.ellipsis, style: tgText(14.5, color: Tg.title, weight: FontWeight.w500, letterSpacing: 0)),
      subtitle: Text(url, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(13, color: Tg.accent, letterSpacing: 0)),
    );
  }

  Widget _pollList(List<Map<String, dynamic>> items) {
    return Column(children: [
      for (final item in items)
        Builder(builder: (context) {
          final q = ((item['meta'] as Map?)?['question'] as String?) ?? 'Poll';
          final total = ((item['poll'] as Map?)?['total'] as num?)?.toInt() ?? 0;
          return ListTile(
            dense: true,
            leading: Container(
              width: 40,
              height: 40,
              decoration: BoxDecoration(color: Tg.accent.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(10)),
              child: Icon(Icons.poll_outlined, color: Tg.accent, size: 21),
            ),
            title: Text(q, maxLines: 2, overflow: TextOverflow.ellipsis, style: tgText(15, color: Tg.title, weight: FontWeight.w500, letterSpacing: 0)),
            subtitle: Text('$total vote${total == 1 ? '' : 's'} · ${_date(item['created_at'] as String?)}',
                style: tgText(12.5, color: Tg.subtitle, letterSpacing: 0)),
          );
        }),
    ]);
  }

  String _date(String? iso) {
    final t = iso == null ? null : DateTime.tryParse(iso)?.toLocal();
    if (t == null) return '';
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return '${t.day} ${months[t.month - 1]} ${t.year}';
  }
}
