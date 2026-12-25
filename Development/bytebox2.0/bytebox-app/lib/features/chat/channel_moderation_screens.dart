import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import 'tg_theme.dart';

/// Pending join requests for an approval-gated channel: approve or reject each.
class JoinRequestsScreen extends ConsumerStatefulWidget {
  final Channel channel;
  const JoinRequestsScreen({super.key, required this.channel});
  @override
  ConsumerState<JoinRequestsScreen> createState() => _JoinRequestsScreenState();
}

class _JoinRequestsScreenState extends ConsumerState<JoinRequestsScreen> {
  List<ChannelPersonRef>? _reqs;
  final Set<String> _busy = {};
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final r = await ref.read(apiClientProvider).listJoinRequests(widget.channel.id);
      if (mounted) setState(() { _reqs = r; _loading = false; });
    } catch (_) {
      if (mounted) setState(() { _error = 'Could not load requests'; _loading = false; });
    }
  }

  Future<void> _act(ChannelPersonRef p, bool approve) async {
    setState(() => _busy.add(p.id));
    final messenger = ScaffoldMessenger.of(context);
    final api = ref.read(apiClientProvider);
    try {
      if (approve) {
        await api.approveJoinRequest(widget.channel.id, p.id);
      } else {
        await api.rejectJoinRequest(widget.channel.id, p.id);
      }
      if (mounted) setState(() => _reqs = _reqs?.where((x) => x.id != p.id).toList());
      messenger.showSnackBar(SnackBar(content: Text(approve ? '${p.displayName} approved' : 'Request declined')));
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not update request')));
    }
    if (mounted) setState(() => _busy.remove(p.id));
  }

  @override
  Widget build(BuildContext context) {
    final reqs = _reqs ?? const <ChannelPersonRef>[];
    return Scaffold(
      backgroundColor: Tg.groupedBg,
      appBar: AppBar(
        backgroundColor: Tg.barBg,
        elevation: 0,
        scrolledUnderElevation: 0,
        leading: IconButton(icon: const Icon(Icons.arrow_back, color: Tg.title), onPressed: () => Navigator.of(context).pop()),
        title: Text('Join Requests', style: tgText(17, color: Tg.title, weight: FontWeight.w600)),
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator(color: Tg.accent))
          : _error != null
              ? Center(child: Text(_error!, style: tgText(15, color: Tg.subtitle)))
              : reqs.isEmpty
                  ? _empty('No pending requests', 'People who ask to join will show up here.')
                  : ListView.separated(
                      itemCount: reqs.length,
                      separatorBuilder: (_, _) => const Divider(height: 0.5, thickness: 0.5, indent: 70, color: Tg.separator),
                      itemBuilder: (_, i) => _tile(reqs[i]),
                    ),
    );
  }

  Widget _tile(ChannelPersonRef p) {
    final busy = _busy.contains(p.id);
    return Container(
      color: Tg.cellBg,
      padding: const EdgeInsets.fromLTRB(16, 9, 12, 9),
      child: Row(
        children: [
          TgAvatar(label: p.displayName.isNotEmpty ? p.displayName : '?', size: 44, imageUrl: p.hasAvatar ? ref.read(apiClientProvider).userAvatarUrl(p.id) : null),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(p.displayName.isEmpty ? 'User' : p.displayName, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(16, color: Tg.title, letterSpacing: 0)),
                if (p.username != null)
                  Text('@${p.username}', maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(13, color: Tg.subtitle, letterSpacing: 0)),
              ],
            ),
          ),
          if (busy)
            const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2, color: Tg.accent))
          else ...[
            IconButton(icon: const Icon(Icons.check_circle, color: Tg.accent), onPressed: () => _act(p, true)),
            IconButton(icon: const Icon(Icons.cancel_outlined, color: Tg.subtitle), onPressed: () => _act(p, false)),
          ],
        ],
      ),
    );
  }
}

/// Banned users for a channel: each can be unbanned (re-allowed to join).
class BannedUsersScreen extends ConsumerStatefulWidget {
  final Channel channel;
  const BannedUsersScreen({super.key, required this.channel});
  @override
  ConsumerState<BannedUsersScreen> createState() => _BannedUsersScreenState();
}

class _BannedUsersScreenState extends ConsumerState<BannedUsersScreen> {
  List<ChannelPersonRef>? _banned;
  final Set<String> _busy = {};
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final b = await ref.read(apiClientProvider).listChannelBans(widget.channel.id);
      if (mounted) setState(() { _banned = b; _loading = false; });
    } catch (_) {
      if (mounted) setState(() { _error = 'Could not load banned users'; _loading = false; });
    }
  }

  Future<void> _unban(ChannelPersonRef p) async {
    setState(() => _busy.add(p.id));
    final messenger = ScaffoldMessenger.of(context);
    try {
      await ref.read(apiClientProvider).unbanChannelMember(widget.channel.id, p.id);
      if (mounted) setState(() => _banned = _banned?.where((x) => x.id != p.id).toList());
      messenger.showSnackBar(SnackBar(content: Text('${p.displayName} unbanned')));
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not unban')));
    }
    if (mounted) setState(() => _busy.remove(p.id));
  }

  @override
  Widget build(BuildContext context) {
    final banned = _banned ?? const <ChannelPersonRef>[];
    return Scaffold(
      backgroundColor: Tg.groupedBg,
      appBar: AppBar(
        backgroundColor: Tg.barBg,
        elevation: 0,
        scrolledUnderElevation: 0,
        leading: IconButton(icon: const Icon(Icons.arrow_back, color: Tg.title), onPressed: () => Navigator.of(context).pop()),
        title: Text('Banned Users', style: tgText(17, color: Tg.title, weight: FontWeight.w600)),
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator(color: Tg.accent))
          : _error != null
              ? Center(child: Text(_error!, style: tgText(15, color: Tg.subtitle)))
              : banned.isEmpty
                  ? _empty('No banned users', 'People you ban from this channel will show up here.')
                  : ListView.separated(
                      itemCount: banned.length,
                      separatorBuilder: (_, _) => const Divider(height: 0.5, thickness: 0.5, indent: 70, color: Tg.separator),
                      itemBuilder: (_, i) => _tile(banned[i]),
                    ),
    );
  }

  Widget _tile(ChannelPersonRef p) {
    final busy = _busy.contains(p.id);
    return Container(
      color: Tg.cellBg,
      padding: const EdgeInsets.fromLTRB(16, 9, 12, 9),
      child: Row(
        children: [
          TgAvatar(label: p.displayName.isNotEmpty ? p.displayName : '?', size: 44, imageUrl: p.hasAvatar ? ref.read(apiClientProvider).userAvatarUrl(p.id) : null),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(p.displayName.isEmpty ? 'User' : p.displayName, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(16, color: Tg.title, letterSpacing: 0)),
                if (p.username != null)
                  Text('@${p.username}', maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(13, color: Tg.subtitle, letterSpacing: 0)),
              ],
            ),
          ),
          busy
              ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2, color: Tg.accent))
              : TextButton(onPressed: () => _unban(p), child: Text('Unban', style: tgText(14.5, color: Tg.accent, weight: FontWeight.w600, letterSpacing: 0))),
        ],
      ),
    );
  }
}

Widget _empty(String title, String body) => Center(
      child: Padding(
        padding: const EdgeInsets.all(36),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Icon(Icons.inbox_outlined, size: 44, color: Tg.subtitle),
            const SizedBox(height: 12),
            Text(title, style: tgText(16, color: Tg.title, weight: FontWeight.w600, letterSpacing: 0)),
            const SizedBox(height: 4),
            Text(body, textAlign: TextAlign.center, style: tgText(14, color: Tg.subtitle, height: 1.3, letterSpacing: 0)),
          ],
        ),
      ),
    );
