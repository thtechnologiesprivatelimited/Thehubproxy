import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import 'tg_theme.dart';

/// Channel Statistics (admin): headline counters + top posts. Telegram parity
/// for the "Statistics" row in Channel Settings.
class ChannelStatsScreen extends ConsumerStatefulWidget {
  final String channelId;
  final String title;
  const ChannelStatsScreen({super.key, required this.channelId, required this.title});

  @override
  ConsumerState<ChannelStatsScreen> createState() => _ChannelStatsScreenState();
}

class _ChannelStatsScreenState extends ConsumerState<ChannelStatsScreen> {
  Map<String, dynamic>? _stats;
  bool _loading = true;
  bool _error = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final s = await ref.read(apiClientProvider).channelStats(widget.channelId);
      if (mounted) setState(() { _stats = s; _loading = false; });
    } catch (_) {
      if (mounted) setState(() { _error = true; _loading = false; });
    }
  }

  int _n(String k) => (_stats?[k] as num?)?.toInt() ?? 0;

  @override
  Widget build(BuildContext context) {
    final top = (_stats?['top_posts'] as List?)?.cast<Map>() ?? const [];
    return Scaffold(
      backgroundColor: Tg.groupedBg,
      appBar: AppBar(
        backgroundColor: Tg.barBg,
        elevation: 0,
        scrolledUnderElevation: 0,
        leading: IconButton(icon: const Icon(Icons.arrow_back, color: Tg.title), onPressed: () => Navigator.pop(context)),
        title: Text('Statistics', style: tgText(17, color: Tg.title, weight: FontWeight.w600, letterSpacing: 0)),
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator(color: Tg.accent))
          : _error
              ? Center(child: Text('Could not load statistics', style: tgText(15, color: Tg.subtitle)))
              : ListView(
                  padding: const EdgeInsets.all(14),
                  children: [
                    // Headline counter cards, two per row.
                    GridView.count(
                      crossAxisCount: 2,
                      shrinkWrap: true,
                      physics: const NeverScrollableScrollPhysics(),
                      mainAxisSpacing: 10,
                      crossAxisSpacing: 10,
                      childAspectRatio: 1.7,
                      children: [
                        _statCard('Subscribers', _n('subscribers'), Icons.people_alt_rounded, const Color(0xFF3B82F6)),
                        _statCard('Posts', _n('posts'), Icons.article_rounded, const Color(0xFF8B5CF6)),
                        _statCard('Views', _n('views'), Icons.visibility_rounded, const Color(0xFF16A34A)),
                        _statCard('Shares', _n('shares'), Icons.reply_rounded, const Color(0xFFF59E0B)),
                        _statCard('Comments', _n('comments'), Icons.mode_comment_rounded, const Color(0xFFEC4899)),
                      ],
                    ),
                    if (top.isNotEmpty) ...[
                      Padding(
                        padding: const EdgeInsets.fromLTRB(4, 20, 4, 8),
                        child: Text('TOP POSTS', style: tgText(13, color: Tg.subtitle, weight: FontWeight.w600, letterSpacing: 0.2)),
                      ),
                      for (final p in top) _topPost(p.cast<String, dynamic>()),
                    ],
                  ],
                ),
    );
  }

  Widget _statCard(String label, int value, IconData icon, Color color) {
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(14)),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Icon(icon, color: color, size: 22),
          Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(_fmt(value), style: tgText(22, color: Tg.title, weight: FontWeight.w700, letterSpacing: 0)),
            Text(label, style: tgText(13, color: Tg.subtitle, letterSpacing: 0)),
          ]),
        ],
      ),
    );
  }

  Widget _topPost(Map<String, dynamic> p) {
    final body = (p['body'] as String?)?.trim() ?? '';
    final kind = (p['kind'] as String?) ?? 'text';
    final label = body.isNotEmpty ? body : (kind == 'text' ? '(no text)' : kind);
    return Container(
      margin: const EdgeInsets.only(bottom: 8),
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(12)),
      child: Row(children: [
        Expanded(child: Text(label, maxLines: 2, overflow: TextOverflow.ellipsis, style: tgText(14.5, color: Tg.title, letterSpacing: 0))),
        const SizedBox(width: 10),
        const Icon(Icons.visibility_rounded, size: 15, color: Tg.subtitle),
        const SizedBox(width: 3),
        Text(_fmt((p['views'] as num?)?.toInt() ?? 0), style: tgText(13.5, color: Tg.subtitle, weight: FontWeight.w600, letterSpacing: 0)),
      ]),
    );
  }

  // Compact number formatting (1.2K, 3.4M). Reuses formatBytes' feel for large counts.
  String _fmt(int n) {
    if (n < 1000) return '$n';
    if (n < 1000000) return '${(n / 1000).toStringAsFixed(n % 1000 == 0 ? 0 : 1)}K';
    return '${(n / 1000000).toStringAsFixed(1)}M';
  }
}
