import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/analytics.dart';
import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../core/session.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import 'add_contact_screen.dart';
import 'channel_create.dart';
import 'channel_view_screen.dart';
import 'chat_thread_screen.dart';
import 'contacts_screen.dart';
import 'realtime.dart';
import 'tg_theme.dart';

/// The Chats tab: a segmented Chats | Channels surface. Listens to the realtime
/// feed so the lists refresh as messages/posts arrive.
class ChatsScreen extends ConsumerStatefulWidget {
  const ChatsScreen({super.key});

  @override
  ConsumerState<ChatsScreen> createState() => _ChatsScreenState();
}

class _ChatsScreenState extends ConsumerState<ChatsScreen> {
  int _seg = 0;
  StreamSubscription<Map<String, dynamic>>? _sub;

  @override
  void initState() {
    super.initState();
    ref.read(analyticsProvider).screenOpened('chat');
    _sub = ref.read(realtimeProvider).events.listen((e) {
      if (!mounted) return;
      switch (e['type']) {
        case 'message':
          ref.invalidate(conversationsProvider);
        case 'channel_post':
          ref.invalidate(myChannelsProvider);
      }
    });
  }

  @override
  void dispose() {
    _sub?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    ref.watch(realtimeProvider); // keep the connection alive
    final myId = ref.watch(sessionProvider).user?.id ?? '';

    return SafeArea(
      bottom: false,
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(20, 14, 20, 8),
            child: Row(
              children: [
                Text('Chats', style: AppText.h1()),
                const Spacer(),
                _AddContactButton(
                  count: ref.watch(incomingRequestsProvider).asData?.value ?? 0,
                  onTap: () => Navigator.of(context).push(
                    MaterialPageRoute(builder: (_) => const AddContactScreen()),
                  ),
                ),
                const SizedBox(width: 10),
                _AddButton(
                  onTap: () => _seg == 0
                      ? Navigator.of(context).push(MaterialPageRoute(builder: (_) => const ContactsScreen()))
                      : openCreateChannel(context, ref),
                ),
              ],
            ),
          ),
          _Segmented(index: _seg, onChange: (i) => setState(() => _seg = i)),
          Expanded(child: _seg == 0 ? _ChatsList(myId: myId) : _ChannelsList()),
        ],
      ),
    );
  }
}

/// Header "add contact" button with an incoming-requests badge.
class _AddContactButton extends StatelessWidget {
  final int count;
  final VoidCallback onTap;
  const _AddContactButton({required this.count, required this.onTap});
  @override
  Widget build(BuildContext context) {
    return Stack(
      clipBehavior: Clip.none,
      children: [
        Material(
          color: AppColors.surface,
          shape: const CircleBorder(),
          child: InkWell(
            customBorder: const CircleBorder(),
            onTap: onTap,
            child: const Padding(padding: EdgeInsets.all(8), child: Icon(Icons.person_add_alt_1_rounded, color: AppColors.primary, size: 20)),
          ),
        ),
        if (count > 0)
          Positioned(
            right: -2,
            top: -2,
            child: Container(
              padding: const EdgeInsets.all(4),
              constraints: const BoxConstraints(minWidth: 16, minHeight: 16),
              alignment: Alignment.center,
              decoration: BoxDecoration(color: AppColors.danger, borderRadius: BorderRadius.circular(8), border: Border.all(color: AppColors.canvas, width: 1.5)),
              child: Text(count > 9 ? '9+' : '$count', style: AppText.caption(color: Colors.white).copyWith(fontSize: 9, fontWeight: FontWeight.w800)),
            ),
          ),
      ],
    );
  }
}

class _AddButton extends StatelessWidget {
  final VoidCallback onTap;
  const _AddButton({required this.onTap});
  @override
  Widget build(BuildContext context) {
    return Material(
      color: AppColors.primary,
      shape: const CircleBorder(),
      child: InkWell(
        customBorder: const CircleBorder(),
        onTap: onTap,
        child: const Padding(padding: EdgeInsets.all(8), child: Icon(Icons.edit_rounded, color: Colors.white, size: 20)),
      ),
    );
  }
}

class _Segmented extends StatelessWidget {
  final int index;
  final ValueChanged<int> onChange;
  const _Segmented({required this.index, required this.onChange});

  @override
  Widget build(BuildContext context) {
    Widget tab(String label, int i) {
      final sel = index == i;
      return Expanded(
        child: GestureDetector(
          onTap: () => onChange(i),
          behavior: HitTestBehavior.opaque,
          child: Column(
            children: [
              const SizedBox(height: 9),
              Text(label, style: tgText(15.5, color: sel ? Tg.accent : Tg.subtitle, weight: FontWeight.w600, letterSpacing: 0)),
              const SizedBox(height: 9),
              AnimatedContainer(
                duration: const Duration(milliseconds: 150),
                height: 3,
                margin: const EdgeInsets.symmetric(horizontal: 24),
                decoration: BoxDecoration(
                  color: sel ? Tg.accent : Colors.transparent,
                  borderRadius: const BorderRadius.vertical(top: Radius.circular(3)),
                ),
              ),
            ],
          ),
        ),
      );
    }

    return Container(
      decoration: const BoxDecoration(border: Border(bottom: BorderSide(color: Tg.barHairline, width: 0.5))),
      child: Row(children: [tab('Chats', 0), tab('Channels', 1)]),
    );
  }
}

class _ChatsList extends ConsumerWidget {
  final String myId;
  const _ChatsList({required this.myId});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final convs = ref.watch(conversationsProvider);
    return Container(
      color: Tg.listBg,
      child: convs.when(
        loading: () => const Center(child: CircularProgressIndicator(color: Tg.accent)),
        error: (e, _) => Center(child: Text('Could not load chats', style: tgText(15, color: Tg.subtitle))),
        data: (list) {
          final archived = list.where((c) => c.archived).toList();
          final active = list.where((c) => !c.archived).toList(); // backend orders pinned-first
          final hasArchived = archived.isNotEmpty;
          // Suggestions sit on top for new/quiet accounts (who most need people
          // to talk to) and drop below the list once the user has real chats.
          final suggestedOnTop = active.length <= 3;
          return RefreshIndicator(
            color: Tg.accent,
            backgroundColor: Colors.white,
            onRefresh: () async => ref.invalidate(conversationsProvider),
            child: ListView(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: const EdgeInsets.only(bottom: 110),
              children: [
                if (hasArchived) _ArchivedEntry(items: archived, myId: myId),
                if (suggestedOnTop) const _SuggestedUsersSection(),
                if (active.isEmpty)
                  Padding(
                    padding: const EdgeInsets.only(top: 40),
                    child: _empty(Icons.forum_outlined, 'No chats yet', 'Tap the pencil to find your contacts on ByteBox.'),
                  )
                else
                  for (var i = 0; i < active.length; i++)
                    _ConversationRow(conv: active[i], myId: myId, last: i == active.length - 1),
                if (!suggestedOnTop) const _SuggestedUsersSection(),
              ],
            ),
          );
        },
      ),
    );
  }
}

/// Instagram-style "Suggested for you" carousel: discoverable users you don't
/// know yet, as horizontally scrolling cards with a one-tap Chat button.
/// Pages in more users as you scroll; hides itself when there's nothing to show.
class _SuggestedUsersSection extends ConsumerStatefulWidget {
  const _SuggestedUsersSection();
  @override
  ConsumerState<_SuggestedUsersSection> createState() => _SuggestedUsersSectionState();
}

class _SuggestedUsersSectionState extends ConsumerState<_SuggestedUsersSection> {
  static const _pageSize = 10;
  final _scroll = ScrollController();
  final List<PublicUser> _users = [];
  final Set<String> _busy = {};
  int _offset = 0;
  bool _loading = false;
  bool _done = false;

  @override
  void initState() {
    super.initState();
    _loadMore();
    _scroll.addListener(() {
      if (_scroll.position.pixels > _scroll.position.maxScrollExtent - 200) _loadMore();
    });
  }

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _loadMore() async {
    if (_loading || _done) return;
    _loading = true;
    try {
      final page = await ref.read(apiClientProvider).suggestedUsers(limit: _pageSize, offset: _offset);
      if (!mounted) return;
      setState(() {
        _offset += page.length;
        _done = page.length < _pageSize;
        final seen = _users.map((u) => u.id).toSet();
        _users.addAll(page.where((u) => !seen.contains(u.id)));
      });
    } catch (_) {
      _done = true; // fail quietly — the section just doesn't render
      if (mounted) setState(() {});
    }
    _loading = false;
  }

  Future<void> _startChat(PublicUser u) async {
    if (_busy.contains(u.id)) return;
    setState(() => _busy.add(u.id));
    final api = ref.read(apiClientProvider);
    final nav = Navigator.of(context);
    try {
      final conv = await api.createConversation(userIds: [u.id]);
      ref.invalidate(conversationsProvider);
      if (!mounted) return;
      setState(() => _users.removeWhere((x) => x.id == u.id));
      nav.push(MaterialPageRoute(builder: (_) => ChatThreadScreen(conversation: conv)));
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not start the chat')));
      }
    }
    if (mounted) setState(() => _busy.remove(u.id));
  }

  @override
  Widget build(BuildContext context) {
    if (_users.isEmpty) return const SizedBox.shrink();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 18, 16, 8),
          child: Text('SUGGESTED FOR YOU', style: tgText(13, color: Tg.sectionText, weight: FontWeight.w400, letterSpacing: -0.1)),
        ),
        SizedBox(
          height: 198,
          child: ListView.builder(
            controller: _scroll,
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 12),
            itemCount: _users.length,
            itemBuilder: (_, i) => _SuggestedCard(
              user: _users[i],
              busy: _busy.contains(_users[i].id),
              onChat: () => _startChat(_users[i]),
              onDismiss: () => setState(() => _users.removeAt(i)),
            ),
          ),
        ),
        const SizedBox(height: 6),
      ],
    );
  }
}

class _SuggestedCard extends StatelessWidget {
  final PublicUser user;
  final bool busy;
  final VoidCallback onChat;
  final VoidCallback onDismiss;
  const _SuggestedCard({required this.user, required this.busy, required this.onChat, required this.onDismiss});

  @override
  Widget build(BuildContext context) {
    final subtitle = (user.bio?.isNotEmpty == true)
        ? user.bio!
        : (user.username != null ? '@${user.username}' : 'On ByteBox');
    return Container(
      width: 148,
      margin: const EdgeInsets.symmetric(horizontal: 4),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: Tg.separator, width: 0.8),
      ),
      child: Stack(
        children: [
          Positioned(
            top: 4,
            right: 4,
            child: InkWell(
              customBorder: const CircleBorder(),
              onTap: onDismiss,
              child: const Padding(padding: EdgeInsets.all(6), child: Icon(Icons.close_rounded, size: 16, color: Tg.subtitle)),
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 16, 12, 12),
            child: Column(
              children: [
                TgAvatar(label: user.name, size: 60),
                const SizedBox(height: 8),
                Text(user.name, maxLines: 1, overflow: TextOverflow.ellipsis, textAlign: TextAlign.center, style: tgText(14.5, color: Tg.title, weight: FontWeight.w600)),
                const SizedBox(height: 2),
                Text(subtitle, maxLines: 2, overflow: TextOverflow.ellipsis, textAlign: TextAlign.center, style: tgText(12.5, color: Tg.subtitle, weight: FontWeight.w400, height: 1.2)),
                const Spacer(),
                SizedBox(
                  width: double.infinity,
                  height: 32,
                  child: Material(
                    color: Tg.accent,
                    borderRadius: BorderRadius.circular(8),
                    child: InkWell(
                      borderRadius: BorderRadius.circular(8),
                      onTap: busy ? null : onChat,
                      child: Center(
                        child: busy
                            ? const SizedBox(width: 15, height: 15, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                            : Text('Chat', style: tgText(13.5, color: Colors.white, weight: FontWeight.w600, letterSpacing: 0)),
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// The "Archived" entry at the top of the chats list → opens the archive.
class _ArchivedEntry extends StatelessWidget {
  final List<Conversation> items;
  final String myId;
  const _ArchivedEntry({required this.items, required this.myId});

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Tg.listBg,
      child: InkWell(
        onTap: () => Navigator.of(context).push(
          MaterialPageRoute(builder: (_) => ArchivedChatsScreen(myId: myId)),
        ),
        child: Container(
          padding: const EdgeInsets.fromLTRB(16, 13, 14, 13),
          decoration: const BoxDecoration(border: Border(bottom: BorderSide(color: Tg.separator, width: 0.6))),
          child: Row(
            children: [
              const Icon(Icons.archive_outlined, color: Tg.subtitle, size: 24),
              const SizedBox(width: 14),
              Expanded(child: Text('Archived', style: tgText(17, color: Tg.title, weight: FontWeight.w600))),
              Text('${items.length}', style: tgText(15, color: Tg.subtitle)),
              const SizedBox(width: 6),
              const Icon(Icons.chevron_right_rounded, color: Tg.subtitle),
            ],
          ),
        ),
      ),
    );
  }
}

/// Archived conversations (long-press a row to unarchive).
class ArchivedChatsScreen extends ConsumerWidget {
  final String myId;
  const ArchivedChatsScreen({super.key, required this.myId});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final archived = (ref.watch(conversationsProvider).asData?.value ?? const <Conversation>[])
        .where((c) => c.archived)
        .toList();
    return Scaffold(
      backgroundColor: Tg.listBg,
      appBar: AppBar(
        backgroundColor: Tg.barBg,
        elevation: 0,
        iconTheme: const IconThemeData(color: Tg.accent),
        title: Text('Archived', style: tgText(17, color: Tg.title, weight: FontWeight.w600)),
      ),
      body: archived.isEmpty
          ? Center(child: Text('No archived chats', style: tgText(15, color: Tg.subtitle)))
          : ListView.builder(
              itemCount: archived.length,
              itemBuilder: (_, i) => _ConversationRow(conv: archived[i], myId: myId, last: i == archived.length - 1),
            ),
    );
  }
}

/// A Telegram chat-list row: avatar · name + preview · time + unread badge.
class _ConversationRow extends ConsumerWidget {
  final Conversation conv;
  final String myId;
  final bool last;
  const _ConversationRow({required this.conv, required this.myId, required this.last});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final preview = conv.lastBody?.isNotEmpty == true ? conv.lastBody! : 'No messages yet';
    return Material(
      color: Tg.listBg,
      child: InkWell(
        onTap: () async {
          await Navigator.of(context).push(MaterialPageRoute(builder: (_) => ChatThreadScreen(conversation: conv)));
          ref.invalidate(conversationsProvider);
        },
        onLongPress: () => _showChatMenu(context, ref, conv),
        child: Padding(
          padding: const EdgeInsets.only(left: 12, top: 8, bottom: 8),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              _ListAvatar(label: conv.displayTitle(myId), group: conv.isGroup, online: conv.peerOnline(myId)),
              const SizedBox(width: 12),
              Expanded(
                child: Container(
                  padding: const EdgeInsets.only(right: 14, top: 5),
                  decoration: last ? null : const BoxDecoration(border: Border(bottom: BorderSide(color: Tg.separator, width: 0.6))),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Expanded(child: Text(conv.displayTitle(myId), maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(17, color: Tg.title, weight: FontWeight.w600))),
                          if (conv.pinned) ...[
                            const SizedBox(width: 6),
                            const Icon(Icons.push_pin_rounded, size: 14, color: Color(0xFFA8A8AC)),
                          ],
                          const SizedBox(width: 8),
                          Text(_clock(conv.lastMessageAt), style: tgText(15, color: const Color(0xFFA8A8AC), weight: FontWeight.w400, letterSpacing: 0)),
                        ],
                      ),
                      const SizedBox(height: 3),
                      Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Expanded(child: Text(preview, maxLines: 2, overflow: TextOverflow.ellipsis, style: tgText(15, color: Tg.message, weight: FontWeight.w400, height: 1.25))),
                          if (conv.unread > 0) ...[
                            const SizedBox(width: 8),
                            Container(
                              margin: const EdgeInsets.only(top: 1),
                              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
                              constraints: const BoxConstraints(minWidth: 22, minHeight: 22),
                              alignment: Alignment.center,
                              decoration: BoxDecoration(color: Tg.badgeBlue, borderRadius: BorderRadius.circular(11)),
                              child: Text(conv.unread > 99 ? '99+' : '${conv.unread}', style: tgText(13.5, color: Colors.white, weight: FontWeight.w600, letterSpacing: 0)),
                            ),
                          ],
                        ],
                      ),
                      const SizedBox(height: 9),
                    ],
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  void _showChatMenu(BuildContext context, WidgetRef ref, Conversation conv) {
    showModalBottomSheet(
      context: context,
      backgroundColor: Colors.white,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(16))),
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              leading: Icon(conv.pinned ? Icons.push_pin_outlined : Icons.push_pin_rounded, color: Tg.accent),
              title: Text(conv.pinned ? 'Unpin' : 'Pin to top', style: tgText(16, color: Tg.title)),
              onTap: () async {
                Navigator.pop(ctx);
                try {
                  await ref.read(apiClientProvider).pinConversation(conv.id, !conv.pinned);
                } catch (_) {}
                ref.invalidate(conversationsProvider);
              },
            ),
            ListTile(
              leading: Icon(conv.archived ? Icons.unarchive_rounded : Icons.archive_rounded, color: Tg.accent),
              title: Text(conv.archived ? 'Unarchive' : 'Archive', style: tgText(16, color: Tg.title)),
              onTap: () async {
                Navigator.pop(ctx);
                try {
                  await ref.read(apiClientProvider).archiveConversation(conv.id, !conv.archived);
                } catch (_) {}
                ref.invalidate(conversationsProvider);
              },
            ),
          ],
        ),
      ),
    );
  }

  // Telegram list time format: today → HH:mm, this week → weekday, else date.
  String _clock(String? iso) {
    if (iso == null) return '';
    final t = DateTime.tryParse(iso)?.toLocal();
    if (t == null) return '';
    final now = DateTime.now();
    final sameDay = t.year == now.year && t.month == now.month && t.day == now.day;
    if (sameDay) {
      return '${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';
    }
    final diff = now.difference(t).inDays;
    if (diff < 7) {
      const wd = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
      return wd[t.weekday - 1];
    }
    return '${t.day}/${t.month}/${t.year % 100}';
  }
}

class _ChannelsList extends ConsumerWidget {
  Future<void> _joinWithLink(BuildContext context, WidgetRef ref) async {
    final controller = TextEditingController();
    final input = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: Colors.white,
        title: Text('Join with link', style: tgText(17, color: Tg.title, weight: FontWeight.w600)),
        content: TextField(
          controller: controller,
          autofocus: true,
          decoration: InputDecoration(hintText: 'Paste invite link or code', hintStyle: tgText(15, color: Tg.placeholder)),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: Text('Cancel', style: tgText(15, color: Tg.subtitle))),
          TextButton(onPressed: () => Navigator.pop(ctx, controller.text.trim()), child: Text('Join', style: tgText(15, color: Tg.accent, weight: FontWeight.w700))),
        ],
      ),
    );
    if (input == null || input.isEmpty) return;
    final token = input.contains('/') ? input.split('/').last : input;
    try {
      final ch = await ref.read(apiClientProvider).joinChannelByToken(token);
      ref.invalidate(myChannelsProvider);
      if (context.mounted) {
        await Navigator.of(context).push(MaterialPageRoute(builder: (_) => ChannelViewScreen(channelId: ch.id)));
        ref.invalidate(myChannelsProvider);
      }
    } catch (e) {
      // Server message covers "This channel is full — …" as well as bad links.
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(apiErrorMessage(e, fallback: 'Invalid or expired invite link'))),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final mine = ref.watch(myChannelsProvider);
    final discover = ref.watch(discoverChannelsProvider);
    return Container(
      color: Tg.listBg,
      child: RefreshIndicator(
        color: Tg.accent,
        backgroundColor: Colors.white,
        onRefresh: () async {
          ref.invalidate(myChannelsProvider);
          ref.invalidate(discoverChannelsProvider);
        },
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.only(bottom: 110),
          children: [
            Material(
              color: Tg.listBg,
              child: InkWell(
                onTap: () => _joinWithLink(context, ref),
                child: Container(
                  padding: const EdgeInsets.fromLTRB(16, 13, 16, 13),
                  decoration: const BoxDecoration(border: Border(bottom: BorderSide(color: Tg.separator, width: 0.6))),
                  child: Row(children: [
                    const Icon(Icons.link_rounded, color: Tg.accent, size: 22),
                    const SizedBox(width: 14),
                    Expanded(child: Text('Join with invite link', style: tgText(16, color: Tg.accent, weight: FontWeight.w500))),
                  ]),
                ),
              ),
            ),
            const _ChannelsHeader('MY CHANNELS'),
            mine.when(
              loading: () => const Padding(padding: EdgeInsets.all(20), child: Center(child: CircularProgressIndicator(color: Tg.accent))),
              error: (e, _) => Padding(padding: const EdgeInsets.fromLTRB(16, 4, 16, 4), child: Text('Could not load', style: tgText(13, color: Tg.subtitle))),
              data: (list) => list.isEmpty
                  ? Padding(padding: const EdgeInsets.fromLTRB(16, 4, 16, 8), child: Text('Tap the pencil to create a channel.', style: tgText(15, color: Tg.subtitle)))
                  : Column(children: [for (var i = 0; i < list.length; i++) _ChannelRow(channel: list[i], last: i == list.length - 1)]),
            ),
            const _ChannelsHeader('DISCOVER'),
            discover.when(
              loading: () => const Padding(padding: EdgeInsets.all(20), child: Center(child: CircularProgressIndicator(color: Tg.accent))),
              error: (e, _) => Padding(padding: const EdgeInsets.fromLTRB(16, 4, 16, 4), child: Text('Could not load', style: tgText(13, color: Tg.subtitle))),
              data: (list) => Column(children: [for (var i = 0; i < list.length; i++) _ChannelRow(channel: list[i], last: i == list.length - 1)]),
            ),
          ],
        ),
      ),
    );
  }
}

class _ChannelsHeader extends StatelessWidget {
  final String text;
  const _ChannelsHeader(this.text);
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 18, 16, 6),
        child: Text(text, style: tgText(13, color: Tg.sectionText, weight: FontWeight.w400, letterSpacing: -0.1)),
      );
}

class _ChannelRow extends ConsumerWidget {
  final Channel channel;
  final bool last;
  const _ChannelRow({required this.channel, required this.last});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final grad = Tg.avatarGradient(channel.title);
    return Material(
      color: Tg.listBg,
      child: InkWell(
        onTap: () async {
          await Navigator.of(context).push(MaterialPageRoute(builder: (_) => ChannelViewScreen(channelId: channel.id)));
          ref.invalidate(myChannelsProvider);
        },
        child: Padding(
          padding: const EdgeInsets.only(left: 13, top: 8, bottom: 8),
          child: Row(
            children: [
              Container(
                width: 54,
                height: 54,
                alignment: Alignment.center,
                decoration: BoxDecoration(shape: BoxShape.circle, gradient: LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: grad)),
                child: Icon(channel.isPublic ? Icons.campaign_rounded : Icons.lock_rounded, color: Colors.white, size: 24),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Container(
                  padding: const EdgeInsets.only(right: 12),
                  decoration: last ? null : const BoxDecoration(border: Border(bottom: BorderSide(color: Tg.separator, width: 0.6))),
                  child: Padding(
                    padding: const EdgeInsets.only(top: 4, bottom: 12),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            if (!channel.isPublic) ...[
                              const Icon(Icons.lock_outline_rounded, size: 14, color: Tg.subtitle),
                              const SizedBox(width: 3),
                            ],
                            Expanded(child: Text(channel.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(17, color: Tg.title, weight: FontWeight.w600))),
                          ],
                        ),
                        const SizedBox(height: 3),
                        Text(
                            channel.about.isNotEmpty
                                ? channel.about
                                : '${channel.subscribers} subscriber${channel.subscribers == 1 ? '' : 's'}'
                                    '${channel.handle != null ? ' · @${channel.handle}' : ''}',
                            maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(15, color: Tg.message)),
                      ],
                    ),
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// A 54px Telegram identity-tinted avatar with an optional online dot.
class _ListAvatar extends StatelessWidget {
  final String label;
  final bool group;
  final bool online;
  const _ListAvatar({required this.label, this.group = false, this.online = false});
  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: 54,
      height: 54,
      child: Stack(
        children: [
          TgAvatar(label: label, size: 54, icon: group ? Icons.group_rounded : null),
          if (online && !group)
            Positioned(
              right: 0,
              bottom: 1,
              child: Container(
                width: 14,
                height: 14,
                decoration: BoxDecoration(
                  color: const Color(0xFF4BCB5C),
                  shape: BoxShape.circle,
                  border: Border.all(color: Tg.listBg, width: 2.4),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

Widget _empty(IconData icon, String title, String body) => Center(
      child: Padding(
        padding: const EdgeInsets.all(32),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              width: 84,
              height: 84,
              decoration: BoxDecoration(color: AppColors.bannerTint, borderRadius: BorderRadius.circular(26)),
              child: Icon(icon, size: 38, color: AppColors.primary),
            ),
            const SizedBox(height: 18),
            Text(title, style: AppText.h2()),
            const SizedBox(height: 6),
            Text(body, style: AppText.body(color: AppColors.textSecondary), textAlign: TextAlign.center),
          ],
        ),
      ),
    );
