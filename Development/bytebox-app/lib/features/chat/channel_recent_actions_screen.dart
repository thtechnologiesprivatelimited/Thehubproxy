import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import 'tg_theme.dart';

/// Channel Recent Actions (admin audit log): who did what, when. Telegram parity
/// for the "Recent Actions" row in Channel Settings.
class ChannelRecentActionsScreen extends ConsumerStatefulWidget {
  final String channelId;
  const ChannelRecentActionsScreen({super.key, required this.channelId});

  @override
  ConsumerState<ChannelRecentActionsScreen> createState() => _ChannelRecentActionsScreenState();
}

class _ChannelRecentActionsScreenState extends ConsumerState<ChannelRecentActionsScreen> {
  List<Map<String, dynamic>>? _actions;
  bool _error = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final a = await ref.read(apiClientProvider).channelAdminLog(widget.channelId);
      if (mounted) setState(() => _actions = a);
    } catch (_) {
      if (mounted) setState(() => _error = true);
    }
  }

  static const _meta = <String, ({IconData icon, Color color, String verb})>{
    'delete_post': (icon: Icons.delete_outline_rounded, color: Color(0xFFE53935), verb: 'deleted a post'),
    'promote': (icon: Icons.shield_outlined, color: Color(0xFF3B82F6), verb: 'promoted to admin'),
    'demote': (icon: Icons.remove_moderator_outlined, color: Color(0xFF8A8A8E), verb: 'demoted to subscriber'),
    'ban': (icon: Icons.block_rounded, color: Color(0xFFE53935), verb: 'banned'),
    'settings': (icon: Icons.tune_rounded, color: Color(0xFF8B5CF6), verb: 'changed'),
    'approve': (icon: Icons.how_to_reg_rounded, color: Color(0xFF16A34A), verb: 'approved'),
    'reject': (icon: Icons.person_off_outlined, color: Color(0xFFF59E0B), verb: 'declined'),
  };

  @override
  Widget build(BuildContext context) {
    final actions = _actions;
    return Scaffold(
      backgroundColor: Tg.groupedBg,
      appBar: AppBar(
        backgroundColor: Tg.barBg,
        elevation: 0,
        scrolledUnderElevation: 0,
        leading: IconButton(icon: const Icon(Icons.arrow_back, color: Tg.title), onPressed: () => Navigator.pop(context)),
        title: Text('Recent Actions', style: tgText(17, color: Tg.title, weight: FontWeight.w600, letterSpacing: 0)),
      ),
      body: _error
          ? Center(child: Text('Could not load recent actions', style: tgText(15, color: Tg.subtitle)))
          : actions == null
              ? const Center(child: CircularProgressIndicator(color: Tg.accent))
              : actions.isEmpty
                  ? Center(child: Text('No recent actions yet', style: tgText(15, color: Tg.subtitle)))
                  : ListView.separated(
                      itemCount: actions.length,
                      separatorBuilder: (_, _) => const Divider(height: 1, indent: 60, color: Tg.separator),
                      itemBuilder: (_, i) => _row(actions[i]),
                    ),
    );
  }

  Widget _row(Map<String, dynamic> a) {
    final action = (a['action'] as String?) ?? '';
    final target = (a['target'] as String?)?.trim() ?? '';
    final actor = (a['actor_name'] as String?) ?? 'Someone';
    final m = _meta[action] ?? (icon: Icons.history_rounded, color: const Color(0xFF8A8A8E), verb: action);
    return ListTile(
      leading: Container(
        width: 40,
        height: 40,
        decoration: BoxDecoration(color: m.color.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(20)),
        child: Icon(m.icon, color: m.color, size: 20),
      ),
      title: Text.rich(
        TextSpan(children: [
          TextSpan(text: actor, style: tgText(15, color: Tg.title, weight: FontWeight.w600, letterSpacing: 0)),
          TextSpan(text: ' ${m.verb}', style: tgText(15, color: Tg.title, letterSpacing: 0)),
          if (target.isNotEmpty) TextSpan(text: ' "$target"', style: tgText(15, color: Tg.subtitle, letterSpacing: 0)),
        ]),
        maxLines: 2,
        overflow: TextOverflow.ellipsis,
      ),
      subtitle: Text(_when(a['created_at'] as String?), style: tgText(12.5, color: Tg.subtitle, letterSpacing: 0)),
    );
  }

  String _when(String? iso) {
    final t = iso == null ? null : DateTime.tryParse(iso)?.toLocal();
    if (t == null) return '';
    final now = DateTime.now();
    final diff = now.difference(t);
    if (diff.inMinutes < 1) return 'just now';
    if (diff.inMinutes < 60) return '${diff.inMinutes}m ago';
    if (diff.inHours < 24) return '${diff.inHours}h ago';
    if (diff.inDays < 7) return '${diff.inDays}d ago';
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return '${t.day} ${months[t.month - 1]} ${t.year}';
  }
}
