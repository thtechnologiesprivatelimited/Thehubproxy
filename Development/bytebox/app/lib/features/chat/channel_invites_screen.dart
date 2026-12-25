import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import 'channel_create.dart' show TgGroup, TgCellDivider;
import 'channel_new_link_screen.dart';
import 'share_sheet.dart';
import 'tg_theme.dart';

/// Invite-link management for a channel (BUG_032 / BUG_048).
///
/// Laid out like Telegram's: the channel's PERMANENT link gets its own card
/// with Copy and Share, and everything else — time-limited or capacity-limited
/// links — lives in an "Additional links" list below. That split matters
/// because the permanent link is the one an admin shares constantly, while the
/// others are made for one occasion and then revoked.
class ChannelInvitesScreen extends ConsumerStatefulWidget {
  final Channel channel;
  const ChannelInvitesScreen({super.key, required this.channel});

  @override
  ConsumerState<ChannelInvitesScreen> createState() => _ChannelInvitesScreenState();
}

class _ChannelInvitesScreenState extends ConsumerState<ChannelInvitesScreen> {
  List<ChannelInvite>? _invites;
  String? _error;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final list = await ref.read(apiClientProvider).listChannelInvites(widget.channel.id);
      if (mounted) {
        setState(() {
          _invites = list;
          _error = null;
        });
      }
    } catch (e) {
      if (mounted) setState(() => _error = apiErrorMessage(e, fallback: 'Could not load invite links'));
    }
  }

  void _toast(String m) => ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(m)));

  /// The permanent link. Oldest first so it stays stable as others are minted —
  /// the link an admin has already pasted somewhere must not silently change
  /// position or identity.
  ChannelInvite? get _primary {
    final list = _invites;
    if (list == null) return null;
    final permanent = list.where((i) => i.isPrimary && !i.isDead).toList();
    if (permanent.isEmpty) return null;
    permanent.sort((a, b) => (a.createdAt ?? DateTime(0)).compareTo(b.createdAt ?? DateTime(0)));
    return permanent.first;
  }

  List<ChannelInvite> get _additional {
    final list = _invites ?? const <ChannelInvite>[];
    final p = _primary;
    return list.where((i) => i.token != p?.token).toList();
  }

  Future<void> _newLink() async {
    final created = await Navigator.of(context).push<bool>(
      MaterialPageRoute(builder: (_) => ChannelNewLinkScreen(channel: widget.channel)),
    );
    if (created == true) await _load();
  }

  /// Mints the permanent link when the channel has none — a channel that has
  /// never been shared. Explicit rather than automatic on open: creating a way
  /// into the channel should be something the admin did, not a side effect of
  /// looking at a screen.
  Future<void> _generatePrimary() async {
    setState(() => _busy = true);
    try {
      await ref.read(apiClientProvider).createChannelInvite(widget.channel.id);
      await _load();
    } catch (e) {
      if (mounted) _toast(apiErrorMessage(e, fallback: 'Could not create invite link'));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _copy(ChannelInvite inv) async {
    await Clipboard.setData(ClipboardData(text: inv.url));
    if (mounted) _toast('Link copied');
  }

  void _share(ChannelInvite inv) =>
      showShareSheet(context, text: inv.url, subject: 'Join ${widget.channel.title} on ByteBox');

  Future<void> _revoke(ChannelInvite inv) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: Colors.white,
        title: Text('Revoke this link?', style: tgText(17, color: Tg.title, weight: FontWeight.w600)),
        content: Text(
          'Anyone who still has it will no longer be able to join. People who already joined stay in the channel.',
          style: tgText(15, color: Tg.subtitle),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text('Cancel', style: tgText(15, color: Tg.subtitle))),
          TextButton(
              onPressed: () => Navigator.pop(ctx, true),
              child: Text('Revoke', style: tgText(15, color: Tg.destructive, weight: FontWeight.w700))),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    try {
      await ref.read(apiClientProvider).deleteChannelInvite(widget.channel.id, inv.token);
      await _load();
      if (mounted) _toast('Link revoked');
    } catch (e) {
      if (mounted) _toast(apiErrorMessage(e, fallback: 'Could not revoke link'));
    }
  }

  @override
  Widget build(BuildContext context) {
    final invites = _invites;
    return Scaffold(
      backgroundColor: Tg.groupedBg,
      appBar: AppBar(
        backgroundColor: Tg.barBg,
        title: Text('Invite Links', style: tgText(17, color: Tg.title, weight: FontWeight.w600)),
      ),
      body: RefreshIndicator(
        onRefresh: _load,
        child: ListView(padding: const EdgeInsets.only(bottom: 28), children: [
          if (_error != null)
            Padding(
              padding: const EdgeInsets.all(24),
              child: Text(_error!, textAlign: TextAlign.center, style: tgText(15, color: Tg.subtitle)),
            )
          else if (invites == null)
            const Padding(padding: EdgeInsets.all(40), child: Center(child: CircularProgressIndicator(strokeWidth: 2)))
          else ...[
            _header(),
            _primaryCard(),
            const SizedBox(height: 16),
            TgGroup(children: [
              ListTile(
                leading: Icon(Icons.add_circle_outline_rounded, color: Tg.accent),
                title: Text('Create a New Link', style: tgText(16, color: Tg.accent, weight: FontWeight.w500)),
                onTap: _busy ? null : _newLink,
              ),
            ]),
            _footnote('You can create additional invite links that have limited time or a limited number of users.'),
            if (_additional.isNotEmpty) ...[
              const SizedBox(height: 22),
              _sectionLabel('ADDITIONAL LINKS'),
              TgGroup(children: [
                for (var i = 0; i < _additional.length; i++) ...[
                  if (i > 0) const TgCellDivider(indent: 16),
                  _InviteRow(
                    invite: _additional[i],
                    onCopy: () => _copy(_additional[i]),
                    onShare: () => _share(_additional[i]),
                    onRevoke: () => _revoke(_additional[i]),
                  ),
                ],
              ]),
            ],
            _footnote('Only people who can invite are able to see these links.'),
          ],
        ]),
      ),
    );
  }

  Widget _header() => Padding(
        padding: const EdgeInsets.fromLTRB(36, 26, 36, 22),
        child: Column(children: [
          Container(
            width: 92,
            height: 92,
            decoration: BoxDecoration(color: Tg.accent.withValues(alpha: 0.12), shape: BoxShape.circle),
            child: Icon(Icons.link_rounded, size: 44, color: Tg.accent),
          ),
          const SizedBox(height: 16),
          Text(
            widget.channel.isPublic
                ? 'Anyone on ByteBox will be able to join your channel by following this link.'
                : 'Anyone with this link will be able to join your private channel.',
            textAlign: TextAlign.center,
            style: tgText(14.5, color: Tg.subtitle),
          ),
        ]),
      );

  Widget _primaryCard() {
    final p = _primary;
    if (p == null) {
      return TgGroup(children: [
        ListTile(
          title: Text('No invite link yet', style: tgText(16, color: Tg.title)),
          subtitle: Text('Create one so people can join.', style: tgText(13, color: Tg.subtitle)),
          trailing: TextButton(
            onPressed: _busy ? null : _generatePrimary,
            child: Text('Generate', style: tgText(15, color: Tg.accent, weight: FontWeight.w600)),
          ),
        ),
      ]);
    }
    return TgGroup(children: [
      Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
        child: Text('Invite Link', style: tgText(15, color: Tg.accent, weight: FontWeight.w600)),
      ),
      Padding(
        padding: const EdgeInsets.fromLTRB(16, 10, 8, 4),
        child: Row(children: [
          Expanded(
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
              decoration: BoxDecoration(color: Tg.searchBg, borderRadius: BorderRadius.circular(10)),
              child: Text(p.url.replaceFirst('https://', ''),
                  maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(15, color: Tg.title)),
            ),
          ),
          PopupMenuButton<String>(
            icon: Icon(Icons.more_vert_rounded, color: Tg.subtitle),
            onSelected: (v) {
              if (v == 'copy') _copy(p);
              if (v == 'share') _share(p);
              if (v == 'revoke') _revoke(p);
            },
            itemBuilder: (_) => [
              const PopupMenuItem(value: 'copy', child: Text('Copy')),
              const PopupMenuItem(value: 'share', child: Text('Share')),
              const PopupMenuItem(value: 'revoke', child: Text('Revoke')),
            ],
          ),
        ]),
      ),
      Padding(
        padding: const EdgeInsets.fromLTRB(16, 4, 16, 16),
        child: Row(children: [
          Expanded(child: _bigButton(icon: Icons.copy_rounded, label: 'Copy', onTap: () => _copy(p))),
          const SizedBox(width: 12),
          Expanded(child: _bigButton(icon: Icons.reply_rounded, label: 'Share', onTap: () => _share(p))),
        ]),
      ),
    ]);
  }

  Widget _bigButton({required IconData icon, required String label, required VoidCallback onTap}) => FilledButton.icon(
        onPressed: onTap,
        icon: Icon(icon, size: 19, color: Colors.white),
        label: Text(label, style: tgText(15.5, color: Colors.white, weight: FontWeight.w600)),
        style: FilledButton.styleFrom(
          backgroundColor: Tg.accent,
          padding: const EdgeInsets.symmetric(vertical: 13),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
        ),
      );

  Widget _sectionLabel(String t) => Padding(
        padding: const EdgeInsets.fromLTRB(28, 0, 28, 8),
        child: Text(t, style: tgText(12.5, color: Tg.groupHeader, weight: FontWeight.w500)),
      );

  Widget _footnote(String text) => Padding(
        padding: const EdgeInsets.fromLTRB(28, 8, 28, 0),
        child: Text(text, style: tgText(13, color: Tg.subtitle)),
      );
}

class _InviteRow extends StatelessWidget {
  final ChannelInvite invite;
  final VoidCallback onCopy;
  final VoidCallback onShare;
  final VoidCallback onRevoke;
  const _InviteRow({required this.invite, required this.onCopy, required this.onShare, required this.onRevoke});

  @override
  Widget build(BuildContext context) {
    // A dead link is shown, not hidden: an admin who shared it needs to see
    // that it stopped working, otherwise "why can nobody join?" has no answer
    // on this screen.
    final dead = invite.isDead;
    final title = invite.name.isNotEmpty ? invite.name : invite.url.replaceFirst('https://', '');
    return ListTile(
      contentPadding: const EdgeInsets.fromLTRB(16, 6, 8, 6),
      title: Text(
        title,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: tgText(15, color: dead ? Tg.subtitle : Tg.title)
            .copyWith(decoration: dead ? TextDecoration.lineThrough : null),
      ),
      subtitle: Padding(
        padding: const EdgeInsets.only(top: 3),
        child: Text(
          dead
              ? (invite.expired ? 'Expired  ·  no longer works' : 'Limit reached  ·  no longer works')
              : [invite.summary, if (invite.approveNewMembers) 'needs approval'].join('  ·  '),
          style: tgText(13, color: dead ? Tg.destructive : Tg.subtitle),
        ),
      ),
      trailing: Row(mainAxisSize: MainAxisSize.min, children: [
        if (!dead) ...[
          IconButton(tooltip: 'Copy', onPressed: onCopy, icon: Icon(Icons.copy_rounded, size: 20, color: Tg.subtitle)),
          IconButton(tooltip: 'Share', onPressed: onShare, icon: Icon(Icons.reply_rounded, size: 20, color: Tg.accent)),
        ],
        IconButton(
            tooltip: 'Revoke',
            onPressed: onRevoke,
            icon: Icon(Icons.delete_outline_rounded, size: 20, color: Tg.destructive)),
      ]),
    );
  }
}
