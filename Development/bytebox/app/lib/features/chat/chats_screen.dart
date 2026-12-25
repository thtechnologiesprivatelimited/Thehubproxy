import 'dart:async';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../app/nav_state.dart';
import '../../core/analytics.dart';
import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../core/session.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import 'add_contact_screen.dart';
import 'channel_create.dart';
import 'channel_view_screen.dart';
import 'chat_preview.dart';
import 'chat_thread_screen.dart';
import 'contacts_screen.dart';
import 'typing_state.dart';
import 'global_search_screen.dart';
import '../stories/stories_bar.dart';
import 'realtime.dart';
import '../stories/story_viewer_screen.dart';
import 'selection_bar.dart';
import 'tg_theme.dart';

/// Compose action shared by the Chats ⋮ menu and the HomeShell compose FAB.
Future<void> chatComposeAction(BuildContext context, WidgetRef ref, String v) async {
  switch (v) {
    case 'contact':
      Navigator.of(context).push(MaterialPageRoute(builder: (_) => const AddContactScreen()));
    case 'group':
      Navigator.of(context).push(MaterialPageRoute(builder: (_) => const ContactsScreen()));
    case 'channel':
      openCreateChannel(context, ref);
    case 'story':
      // The stories row used to carry the only "post a story" button. Removing
      // the row must not remove the feature, so it lives here now.
      await addStory(context, ref);
    case 'saved':
      final messenger = ScaffoldMessenger.of(context);
      try {
        final conv = await ref.read(apiClientProvider).savedMessages();
        if (context.mounted) {
          Navigator.of(context).push(MaterialPageRoute(builder: (_) => ChatThreadScreen(conversation: conv)));
        }
      } catch (_) {
        messenger.showSnackBar(const SnackBar(content: Text('Could not open Saved Messages')));
      }
  }
}

/// Telegram-style compose sheet: New group / New channel / Saved messages.
void showChatComposeSheet(BuildContext context, WidgetRef ref) {
  showModalBottomSheet<void>(
    context: context,
    backgroundColor: AppColors.surface,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(18))),
    builder: (ctx) => SafeArea(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          const SizedBox(height: 8),
          for (final o in const [('group', Icons.group_add_rounded, 'New group'), ('channel', Icons.campaign_rounded, 'New channel'), ('saved', Icons.bookmark_rounded, 'Saved messages')])
            ListTile(
              leading: Icon(o.$2, color: AppColors.primary),
              title: Text(o.$3, style: AppText.body()),
              onTap: () {
                Navigator.pop(ctx);
                chatComposeAction(context, ref, o.$1);
              },
            ),
        ],
      ),
    ),
  );
}

/// The Chats tab: a segmented Chats | Channels surface. Listens to the realtime
/// feed so the lists refresh as messages/posts arrive.
/// Selected conversation / channel ids for LIST multi-select (empty ⇒ off).
class _SelSet extends Notifier<Set<String>> {
  @override
  Set<String> build() => <String>{};
  void toggle(String id) {
    final s = {...state};
    if (!s.remove(id)) s.add(id);
    state = s;
  }

  void select(String id) {
    if (!state.contains(id)) state = {...state, id};
  }

  void clear() => state = <String>{};

  void drop(String id) {
    if (state.contains(id)) state = {...state}..remove(id);
  }
}

final selectedConvsProvider = NotifierProvider<_SelSet, Set<String>>(_SelSet.new);
final selectedChannelsProvider = NotifierProvider<_SelSet, Set<String>>(_SelSet.new);
// Conversations mid archive/unarchive — hidden from both lists during the swipe
// so the row animates away, until the refreshed list reflects the new state.
final hiddenConvsProvider = NotifierProvider<_SelSet, Set<String>>(_SelSet.new);

// A single, cancellable dismiss timer shared by every archive/unarchive toast.
// Flutter's built-in SnackBar auto-dismiss timer proved unreliable on this flow
// (the undo toast could stay up indefinitely), so we drive dismissal explicitly
// and reuse one timer — no stacking, no duplicate timers, no leak.
Timer? _undoSnackTimer;

/// Shows a brief, self-dismissing Undo toast (Telegram-style): replaces any
/// prior toast, then closes THIS toast after ~3s via an explicit timer.
///
/// Why the explicit timer: Flutter only arms a SnackBar's built-in auto-dismiss
/// timer once its entrance animation reports `completed`. On archive/unarchive we
/// invalidate a provider right after showing the toast, and that rebuild can
/// interrupt the entrance animation so it never "completes" — leaving the toast
/// up indefinitely (the reported "permanent" banner). Closing the returned
/// controller on our own timer is independent of that, so it always dismisses.
void _showUndoSnack(ScaffoldMessengerState messenger, String text, VoidCallback onUndo) {
  _undoSnackTimer?.cancel();
  messenger.clearSnackBars();
  final controller = messenger.showSnackBar(SnackBar(
    content: Text(text),
    duration: const Duration(seconds: 3),
    action: SnackBarAction(label: 'Undo', onPressed: onUndo),
  ));
  _undoSnackTimer = Timer(const Duration(milliseconds: 3200), () {
    _undoSnackTimer = null;
    try {
      controller.close();
    } catch (_) {/* already closed / messenger gone */}
  });
}

/// Swipe archive/unarchive with an Undo snackbar (Telegram-style).
Future<void> _archiveConv(BuildContext context, WidgetRef ref, Conversation conv, {required bool archive}) async {
  final messenger = ScaffoldMessenger.of(context);
  final hidden = ref.read(hiddenConvsProvider.notifier);
  hidden.select(conv.id);
  final api = ref.read(apiClientProvider);
  try {
    await api.archiveConversation(conv.id, archive);
    ref.invalidate(conversationsProvider);
    _showUndoSnack(messenger, archive ? 'Chat archived.' : 'Chat unarchived.', () async {
      try {
        await api.archiveConversation(conv.id, !archive);
      } catch (_) {}
      hidden.drop(conv.id);
      ref.invalidate(conversationsProvider);
    });
    Future.delayed(const Duration(milliseconds: 600), () => hidden.drop(conv.id));
  } catch (_) {
    hidden.drop(conv.id);
    messenger.showSnackBar(const SnackBar(content: Text('Could not archive')));
  }
}

// Channels mid archive/unarchive — hidden from the list during the swipe so the
// row animates away until the refreshed list reflects the new state.
final hiddenChannelsProvider = NotifierProvider<_SelSet, Set<String>>(_SelSet.new);

/// Swipe archive/unarchive a channel with an Undo snackbar (mirrors chats).
Future<void> _archiveChannel(BuildContext context, WidgetRef ref, Channel channel, {required bool archive}) async {
  final messenger = ScaffoldMessenger.of(context);
  final hidden = ref.read(hiddenChannelsProvider.notifier);
  hidden.select(channel.id);
  final api = ref.read(apiClientProvider);
  try {
    await api.setChannelArchived(channel.id, archive);
    ref.invalidate(myChannelsProvider);
    _showUndoSnack(messenger, archive ? 'Channel archived.' : 'Channel unarchived.', () async {
      try {
        await api.setChannelArchived(channel.id, !archive);
      } catch (_) {}
      hidden.drop(channel.id);
      ref.invalidate(myChannelsProvider);
    });
    Future.delayed(const Duration(milliseconds: 600), () => hidden.drop(channel.id));
  } catch (_) {
    hidden.drop(channel.id);
    messenger.showSnackBar(const SnackBar(content: Text('Could not archive')));
  }
}

class ChatsScreen extends ConsumerStatefulWidget {
  /// Which segment to open on: 0 = Chats, 1 = Channels. Deep links that mean
  /// "go look at channels" (the retention push) open straight on Channels
  /// instead of making the user find the segment themselves.
  final int initialSegment;

  const ChatsScreen({super.key, this.initialSegment = 0});

  @override
  ConsumerState<ChatsScreen> createState() => _ChatsScreenState();
}

class _ChatsScreenState extends ConsumerState<ChatsScreen> {
  late int _seg = widget.initialSegment;
  StreamSubscription<Map<String, dynamic>>? _sub;
  // One-shot auto-flip to Channels for users with no conversations (see build).
  bool _userPicked = false;
  bool _autoFlipped = false;

  @override
  void initState() {
    super.initState();
    ref.read(analyticsProvider).screenOpened('chat');
    // A channel notification tapped while this tab is already mounted needs to
    // move the segment. The provider is the shared channel for that (writing to
    // one during build throws, hence the post-frame read here and the listener
    // in build).
    final wanted = ref.read(chatsSegmentProvider);
    if (wanted != _seg) _seg = wanted;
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

  /// Mirrors provider → local segment for as long as this screen is mounted.
  /// Local `_seg` stays the source of truth for taps on the segmented control so
  /// ordinary use never round-trips through a provider write.
  void _syncSegment() {
    ref.listen<int>(chatsSegmentProvider, (_, next) {
      if (mounted && next != _seg) setState(() => _seg = next);
    });
  }

  @override
  void dispose() {
    _sub?.cancel();
    super.dispose();
  }


  @override
  Widget build(BuildContext context) {
    _syncSegment();
    ref.watch(realtimeProvider); // keep the connection alive
    final myId = ref.watch(sessionProvider).user?.id ?? '';
    final selConvs = ref.watch(selectedConvsProvider);
    final selChans = ref.watch(selectedChannelsProvider);
    // A new user opening this tab lands on Chats — which for them is an empty
    // list with a "tap the pencil" hint — while the auto-joined channel full of
    // content sits one tap away behind the Channels segment. Flip there once,
    // when they have channels but no conversations. One-shot after data
    // resolves; never fights a user tap (_userPicked) or a deep-link write to
    // chatsSegmentProvider (_syncSegment still wins later, and a pending
    // provider value was already consumed in initState).
    if (!_userPicked && !_autoFlipped && _seg == 0 && widget.initialSegment == 0) {
      final convs = ref.watch(conversationsProvider).asData?.value;
      final chans = ref.watch(myChannelsProvider).asData?.value;
      if (convs != null && chans != null) {
        _autoFlipped = true;
        if (convs.isEmpty && chans.isNotEmpty) _seg = 1;
      }
    }
    final selecting = _seg == 0 ? selConvs.isNotEmpty : selChans.isNotEmpty;

    return PopScope(
      canPop: !selecting,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _clearSelection();
      },
      child: SafeArea(
        bottom: false,
        child: Column(
          children: [
            selecting ? _selectionHeader(_seg == 0 ? selConvs.length : selChans.length) : _normalHeader(context),
            if (!selecting) _searchBar(context),
            if (!selecting)
              _Segmented(
                  index: _seg,
                  onChange: (i) => setState(() {
                        _userPicked = true;
                        _seg = i;
                      })),
            Expanded(child: _seg == 0 ? _ChatsList(myId: myId) : _ChannelsList()),
          ],
        ),
      ),
    );
  }

  /// Read-only search pill under the header. Tapping opens GlobalSearchScreen,
  /// which already searches chats, people, messages and channels — a second
  /// inline filter here would search less and disagree with it.
  Widget _searchBar(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 2, 16, 10),
        child: GestureDetector(
          onTap: () => Navigator.of(context).push(
            MaterialPageRoute(builder: (_) => const GlobalSearchScreen()),
          ),
          child: Container(
            height: 40,
            padding: const EdgeInsets.symmetric(horizontal: 12),
            decoration: BoxDecoration(color: Tg.searchBg, borderRadius: BorderRadius.circular(20)),
            child: Row(children: [
              Icon(Icons.search_rounded, color: Tg.searchText, size: 20),
              const SizedBox(width: 8),
              Text('Search Chats', style: tgText(15.5, color: Tg.searchText, letterSpacing: 0)),
            ]),
          ),
        ),
      );

  Widget _normalHeader(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(20, 14, 20, 8),
        child: Row(
          children: [
            // The product name, Telegram-style — the tab strip below already
            // says which list you are looking at, so repeating "Chats" here
            // spent the most prominent line on a word that is already on screen.
            // Your own avatar, ringed when you have a live story. Without it,
            // your profile and your own story were only reachable through the
            // Me tab — two taps and a different screen to see what you posted.
            const _MyAvatarButton(),
            const SizedBox(width: 12),
            Text('ByteBox', style: AppText.h1(color: AppColors.primary)),
            const Spacer(),
            // Search moved into a bar below the header, and Add Contact into
            // the ⋮ menu, leaving one control where Telegram has one.
            // ⋮ compose menu (Telegram-style): New group / channel / Saved.
            PopupMenuButton<String>(
              offset: const Offset(0, 46),
              color: AppColors.surface,
              onSelected: (v) => chatComposeAction(context, ref, v),
              itemBuilder: (_) => [
                PopupMenuItem(value: 'contact', child: _menuRow(Icons.person_add_alt_1_rounded, 'New contact')),
                PopupMenuItem(value: 'group', child: _menuRow(Icons.group_add_rounded, 'New group')),
                PopupMenuItem(value: 'channel', child: _menuRow(Icons.campaign_rounded, 'New channel')),
                PopupMenuItem(value: 'story', child: _menuRow(Icons.add_circle_outline_rounded, 'Add story')),
                PopupMenuItem(value: 'saved', child: _menuRow(Icons.bookmark_rounded, 'Saved messages')),
              ],
              child: Padding(
                padding: const EdgeInsets.all(6),
                child: Icon(Icons.more_vert_rounded, color: Tg.title, size: 24),
              ),
            ),
          ],
        ),
      );

  // Contextual header shown while rows are selected. Actions adapt to the tab.
  Widget _selectionHeader(int count) {
    final channels = _seg == 1;
    return Padding(
      padding: const EdgeInsets.fromLTRB(4, 8, 6, 6),
      child: Row(
        children: [
          IconButton(icon: Icon(Icons.close_rounded, color: Tg.title), onPressed: _clearSelection),
          Text('$count', style: AppText.h1().copyWith(fontSize: 22)),
          const Spacer(),
          if (!channels) _selAction(Icons.done_all_rounded, 'Mark read', _markReadSelected),
          // Pin works on both tabs now. It was chats-only because channels had
          // no pin to set — the ordering lives on the membership row, and
          // channel_members simply had no column for it.
          _selAction(Icons.push_pin_outlined, 'Pin', channels ? _pinSelectedChannels : _pinSelected),
          if (!channels) _selAction(Icons.archive_outlined, 'Archive', _archiveSelected),
          _selAction(Icons.volume_off_outlined, 'Mute', channels ? _muteSelectedChannels : _muteSelected),
          _selAction(Icons.delete_outline_rounded, 'Delete', channels ? _deleteSelectedChannels : _deleteSelectedConvs, danger: true),
        ],
      ),
    );
  }

  Widget _selAction(IconData icon, String tip, VoidCallback onTap, {bool danger = false}) =>
      IconButton(icon: Icon(icon, color: danger ? Tg.destructive : Tg.accent), tooltip: tip, onPressed: onTap);

  // ── List multi-select bulk actions ───────────────────────────────────────────
  void _clearSelection() {
    ref.read(selectedConvsProvider.notifier).clear();
    ref.read(selectedChannelsProvider.notifier).clear();
  }

  List<Conversation> get _selConvList {
    final ids = ref.read(selectedConvsProvider);
    final all = ref.read(conversationsProvider).asData?.value ?? const <Conversation>[];
    return all.where((c) => ids.contains(c.id)).toList();
  }

  Future<void> _runConvs(Future<void> Function(ApiClient, String) op) async {
    final ids = ref.read(selectedConvsProvider).toList();
    final api = ref.read(apiClientProvider);
    final messenger = ScaffoldMessenger.of(context);
    _clearSelection();
    // Keep going when one item fails, but do NOT stay silent about it. The pin
    // cap refuses with a 409 that explains itself; swallowing it leaves the user
    // tapping a control that appears to do nothing.
    String? failure;
    for (final id in ids) {
      try {
        await op(api, id);
      } catch (e) {
        failure ??= apiErrorMessage(e, fallback: 'Some chats could not be updated');
      }
    }
    if (failure != null) {
      messenger.showSnackBar(SnackBar(content: Text(failure)));
    }
    ref.invalidate(conversationsProvider);
  }

  Future<void> _runChannels(Future<void> Function(ApiClient, Channel) op) async {
    final ids = ref.read(selectedChannelsProvider);
    final all = ref.read(myChannelsProvider).asData?.value ?? const <Channel>[];
    final sel = all.where((c) => ids.contains(c.id)).toList();
    final api = ref.read(apiClientProvider);
    _clearSelection();
    for (final ch in sel) {
      try {
        await op(api, ch);
      } catch (_) {/* skip */}
    }
    ref.invalidate(myChannelsProvider);
  }

  Future<void> _deleteSelectedConvs() async {
    final n = ref.read(selectedConvsProvider).length;
    if (!await _confirm('Delete $n chat${n == 1 ? '' : 's'}?', 'This deletes them for you. This can\'t be undone.')) return;
    await _runConvs((api, id) => api.deleteConversation(id));
  }

  Future<void> _muteSelected() async {
    final sel = _selConvList;
    final allMuted = sel.isNotEmpty && sel.every((c) => c.muted);
    await _runConvs((api, id) => api.muteConversation(id, !allMuted));
  }

  Future<void> _archiveSelected() async {
    final sel = _selConvList;
    final allArch = sel.isNotEmpty && sel.every((c) => c.archived);
    await _runConvs((api, id) => api.archiveConversation(id, !allArch));
  }

  Future<void> _pinSelected() async {
    final sel = _selConvList;
    final allPinned = sel.isNotEmpty && sel.every((c) => c.pinned);
    await _runConvs((api, id) => api.pinConversation(id, !allPinned));
  }

  Future<void> _markReadSelected() async {
    // Read cursor set high so every message counts as read.
    await _runConvs((api, id) => api.markConversationRead(id, 1 << 31));
  }

  Future<void> _pinSelectedChannels() async {
    final ids = ref.read(selectedChannelsProvider);
    final all = ref.read(myChannelsProvider).asData?.value ?? const <Channel>[];
    final sel = all.where((c) => ids.contains(c.id)).toList();
    // All pinned → unpin; otherwise pin. Same rule as mute and archive, so a
    // mixed selection resolves one way rather than toggling each row apart.
    final allPinned = sel.isNotEmpty && sel.every((c) => c.pinned);
    await _runChannels((api, ch) => api.pinChannel(ch.id, !allPinned));
  }

  Future<void> _muteSelectedChannels() async {
    final ids = ref.read(selectedChannelsProvider);
    final all = ref.read(myChannelsProvider).asData?.value ?? const <Channel>[];
    final sel = all.where((c) => ids.contains(c.id)).toList();
    final allMuted = sel.isNotEmpty && sel.every((c) => c.muted);
    await _runChannels((api, ch) => api.setChannelMuted(ch.id, !allMuted));
  }

  Future<void> _deleteSelectedChannels() async {
    final n = ref.read(selectedChannelsProvider).length;
    if (!await _confirm('Leave $n channel${n == 1 ? '' : 's'}?', 'Channels you own are deleted; others you leave. This can\'t be undone.')) return;
    await _runChannels((api, ch) => ch.myRole == 'owner' ? api.deleteChannel(ch.id) : api.unsubscribeChannel(ch.id));
  }

  Future<bool> _confirm(String title, String body) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: Colors.white,
        title: Text(title, style: tgText(17, color: Tg.title, weight: FontWeight.w600, letterSpacing: 0)),
        content: Text(body, style: tgText(14, color: Tg.subtitle, letterSpacing: 0)),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text('Cancel', style: tgText(15, color: Tg.accent, letterSpacing: 0))),
          TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text('OK', style: tgText(15, color: Tg.destructive, weight: FontWeight.w600, letterSpacing: 0))),
        ],
      ),
    );
    return ok == true;
  }

  Widget _menuRow(IconData icon, String label) => Row(
        children: [
          Icon(icon, size: 20, color: AppColors.primary),
          const SizedBox(width: 12),
          Text(label, style: AppText.body()),
        ],
      );
}

/// Header "add contact" button with an incoming-requests badge.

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
      decoration: BoxDecoration(border: Border(bottom: BorderSide(color: Tg.barHairline, width: 0.5))),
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
    // Who currently has a story, for the avatar ring. Uses the same provider the
    // stories row used, so removing the row cost no data — only the surface.
    final storyGroups = (ref.watch(storiesProvider).asData?.value ?? const <StoryGroup>[])
        .where((g) => !g.isSelf)
        .toList();
    return Container(
      color: Tg.listBg,
      child: convs.when(
        loading: () => Center(child: CircularProgressIndicator(color: Tg.accent)),
        error: (e, _) => Center(child: Text('Could not load chats', style: tgText(15, color: Tg.subtitle))),
        data: (list) {
          final hidden = ref.watch(hiddenConvsProvider);
          final archived = list.where((c) => c.archived && !hidden.contains(c.id)).toList();
          final active = list.where((c) => !c.archived && !hidden.contains(c.id)).toList(); // backend orders pinned-first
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
              padding: const EdgeInsets.only(bottom: 88),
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
                    _ConversationRow(conv: active[i], myId: myId, last: i == active.length - 1, storyGroups: storyGroups),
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
              child: Padding(padding: EdgeInsets.all(6), child: Icon(Icons.close_rounded, size: 16, color: Tg.subtitle)),
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 16, 12, 12),
            child: Column(
              children: [
                TgAvatar(label: user.name, size: 60, imageUrl: user.avatarUrl),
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

/// The "Archived Chats" entry pinned at the top of the chats list → opens the
/// archive. Shows the latest archived chat as a preview and an unread badge.
class _ArchivedEntry extends StatelessWidget {
  final List<Conversation> items;
  final String myId;
  const _ArchivedEntry({required this.items, required this.myId});

  @override
  Widget build(BuildContext context) {
    final unread = items.fold<int>(0, (s, c) => s + c.unread);
    final preview = items.isNotEmpty ? items.first.displayTitle(myId) : '';
    return Material(
      color: Tg.listBg,
      child: InkWell(
        onTap: () => Navigator.of(context).push(
          MaterialPageRoute(builder: (_) => ArchivedChatsScreen(myId: myId)),
        ),
        child: Container(
          padding: const EdgeInsets.fromLTRB(12, 8, 14, 8),
          decoration: BoxDecoration(border: Border(bottom: BorderSide(color: Tg.separator, width: 0.6))),
          child: Row(
            children: [
              Container(
                width: 48,
                height: 48,
                alignment: Alignment.center,
                decoration: BoxDecoration(color: Tg.muteGray, borderRadius: BorderRadius.circular(14)),
                child: const Icon(Icons.archive_rounded, color: Colors.white, size: 26),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('Archived Chats', style: tgText(17, color: Tg.title, weight: FontWeight.w600)),
                    const SizedBox(height: 2),
                    Text(preview, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(15, color: Tg.message)),
                  ],
                ),
              ),
              if (unread > 0)
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
                  constraints: const BoxConstraints(minWidth: 22, minHeight: 22),
                  alignment: Alignment.center,
                  decoration: BoxDecoration(color: Tg.muteGray, borderRadius: BorderRadius.circular(11)),
                  child: Text(unread > 99 ? '99+' : '$unread', style: tgText(13.5, color: Colors.white, weight: FontWeight.w600, letterSpacing: 0)),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Archived conversations. Search filters the list; swipe a row to unarchive.
class ArchivedChatsScreen extends ConsumerStatefulWidget {
  final String myId;
  const ArchivedChatsScreen({super.key, required this.myId});
  @override
  ConsumerState<ArchivedChatsScreen> createState() => _ArchivedChatsScreenState();
}

class _ArchivedChatsScreenState extends ConsumerState<ArchivedChatsScreen> {
  String _q = '';

  Future<void> _bulk(Future<void> Function(ApiClient, String) op) async {
    final ids = ref.read(selectedConvsProvider).toList();
    final api = ref.read(apiClientProvider);
    ref.read(selectedConvsProvider.notifier).clear();
    for (final id in ids) {
      try {
        await op(api, id);
      } catch (_) {/* skip */}
    }
    ref.invalidate(conversationsProvider);
  }

  Future<void> _muteSel() async {
    final ids = ref.read(selectedConvsProvider);
    final all = ref.read(conversationsProvider).asData?.value ?? const <Conversation>[];
    final sel = all.where((c) => ids.contains(c.id)).toList();
    final allMuted = sel.isNotEmpty && sel.every((c) => c.muted);
    await _bulk((api, id) => api.muteConversation(id, !allMuted));
  }

  Future<void> _deleteSel() async {
    final n = ref.read(selectedConvsProvider).length;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: Colors.white,
        title: Text('Delete $n chat${n == 1 ? '' : 's'}?', style: tgText(17, color: Tg.title, weight: FontWeight.w600, letterSpacing: 0)),
        content: Text('This deletes them for you. This can\'t be undone.', style: tgText(14, color: Tg.subtitle, letterSpacing: 0)),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text('Cancel', style: tgText(15, color: Tg.accent, letterSpacing: 0))),
          TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text('Delete', style: tgText(15, color: Tg.destructive, weight: FontWeight.w600, letterSpacing: 0))),
        ],
      ),
    );
    if (ok != true) return;
    await _bulk((api, id) => api.deleteConversation(id));
  }

  @override
  Widget build(BuildContext context) {
    final hidden = ref.watch(hiddenConvsProvider);
    var archived = (ref.watch(conversationsProvider).asData?.value ?? const <Conversation>[])
        .where((c) => c.archived && !hidden.contains(c.id))
        .toList();
    if (_q.isNotEmpty) {
      final ql = _q.toLowerCase();
      archived = archived.where((c) => c.displayTitle(widget.myId).toLowerCase().contains(ql)).toList();
    }
    final selected = ref.watch(selectedConvsProvider);
    final selecting = selected.isNotEmpty;
    return PopScope(
      canPop: !selecting,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) ref.read(selectedConvsProvider.notifier).clear();
      },
      child: Scaffold(
      backgroundColor: Tg.listBg,
      appBar: selecting
          ? SelectionAppBar(
              count: selected.length,
              onClose: () => ref.read(selectedConvsProvider.notifier).clear(),
              actions: [
                selectionAction(Icons.unarchive_rounded, 'Unarchive', () => _bulk((api, id) => api.archiveConversation(id, false))),
                selectionAction(Icons.done_all_rounded, 'Mark read', () => _bulk((api, id) => api.markConversationRead(id, 1 << 31))),
                selectionAction(Icons.volume_off_outlined, 'Mute', _muteSel),
                selectionAction(Icons.delete_outline_rounded, 'Delete', _deleteSel, color: Tg.destructive),
              ],
            )
          : AppBar(
              backgroundColor: Tg.barBg,
              elevation: 0,
              iconTheme: IconThemeData(color: Tg.accent),
              title: Text('Archived Chats', style: tgText(17, color: Tg.title, weight: FontWeight.w600)),
            ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
            child: Container(
              height: 40,
              padding: const EdgeInsets.symmetric(horizontal: 12),
              decoration: BoxDecoration(color: Tg.searchBg, borderRadius: BorderRadius.circular(20)),
              child: Row(children: [
                Icon(Icons.search_rounded, color: Tg.searchText, size: 20),
                const SizedBox(width: 8),
                Expanded(
                  child: TextField(
                    onChanged: (v) => setState(() => _q = v.trim()),
                    style: tgText(15.5, color: Tg.title, letterSpacing: 0),
                    decoration: InputDecoration(
                      isDense: true,
                      border: InputBorder.none,
                      hintText: 'Search Chats',
                      hintStyle: tgText(15.5, color: Tg.searchText, letterSpacing: 0),
                    ),
                  ),
                ),
              ]),
            ),
          ),
          Expanded(
            child: archived.isEmpty
                ? Center(child: Text(_q.isEmpty ? 'No archived chats' : 'No results', style: tgText(15, color: Tg.subtitle)))
                : ListView.builder(
                    itemCount: archived.length,
                    itemBuilder: (_, i) => _ConversationRow(conv: archived[i], myId: widget.myId, last: i == archived.length - 1),
                  ),
          ),
        ],
      ),
      ),
    );
  }
}

/// A Telegram chat-list row: avatar · name + preview · time + unread badge.
class _ConversationRow extends ConsumerWidget {
  final Conversation conv;
  final String myId;
  final bool last;

  /// Active story rings. Kept as the whole list rather than a set of ids
  /// because opening the viewer needs both the list and this peer's index in it.
  final List<StoryGroup> storyGroups;
  const _ConversationRow({required this.conv, required this.myId, required this.last, this.storyGroups = const []});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final preview = chatPreviewFor(conv);
    final tick = chatRowTick(conv, myId);
    // Someone typing replaces the preview line entirely, the way Telegram does
    // — not appended to it. The last message is still on screen just above in
    // the thread, whereas "is about to say something" is only true right now.
    final typistId = ref.watch(typingConversationsProvider)[conv.id];
    final typingLabel = typistId == null
        ? null
        : conv.isGroup
            // In a group the name is the whole point: three people type in the
            // same row and an anonymous "typing…" says nothing about whether
            // the one you are waiting on is the one writing.
            ? switch (_nameOf(conv, typistId)) {
                '' => 'typing…',
                final n => '$n is typing…',
              }
            : 'typing…';
    // In a group, who spoke matters as much as what they said.
    final speaker = conv.isGroup && conv.lastSenderId != null && conv.lastSenderId != myId
        ? _nameOf(conv, conv.lastSenderId!)
        : '';
    final sel = ref.watch(selectedConvsProvider);
    final selecting = sel.isNotEmpty;
    final isSel = sel.contains(conv.id);
    // A group wears its own stories; a DM wears the peer's. Matching a group on
    // the author instead put the ring on whichever DM that person happened to
    // have — or nowhere.
    final peerId = conv.isGroup ? null : conv.other(myId)?.id;
    final storyIdx = conv.isGroup
        ? storyGroups.indexWhere((g) => g.isGroup && g.conversationId == conv.id)
        : (peerId == null ? -1 : storyGroups.indexWhere((g) => !g.isGroup && !g.isChannel && g.authorId == peerId));
    return Dismissible(
      key: ValueKey('arch_${conv.id}'),
      direction: selecting ? DismissDirection.none : DismissDirection.startToEnd,
      onDismissed: (_) => _archiveConv(context, ref, conv, archive: !conv.archived),
      background: Container(
        color: Tg.accent,
        alignment: Alignment.centerLeft,
        padding: const EdgeInsets.only(left: 24),
        child: Icon(conv.archived ? Icons.unarchive_rounded : Icons.archive_rounded, color: Colors.white, size: 26),
      ),
      child: Material(
        color: isSel ? Tg.accent.withValues(alpha: 0.10) : Tg.listBg,
        child: InkWell(
        onTap: selecting
            ? () => ref.read(selectedConvsProvider.notifier).toggle(conv.id)
            : () async {
                await Navigator.of(context).push(MaterialPageRoute(builder: (_) => ChatThreadScreen(conversation: conv)));
                ref.invalidate(conversationsProvider);
              },
        onLongPress: () => ref.read(selectedConvsProvider.notifier).select(conv.id),
        child: Padding(
          padding: const EdgeInsets.only(left: 12, top: 8, bottom: 8),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              if (selecting)
                Padding(
                  padding: const EdgeInsets.only(right: 8, top: 12),
                  child: Icon(isSel ? Icons.check_circle_rounded : Icons.radio_button_unchecked_rounded,
                      color: isSel ? Tg.accent : Tg.muteGray, size: 22),
                ),
              GestureDetector(
                // Only intercept when there is a story to show and we are not
                // multi-selecting; otherwise the tap belongs to the row.
                onTap: (storyIdx < 0 || selecting)
                    ? null
                    : () => Navigator.of(context)
                        .push(MaterialPageRoute(
                          fullscreenDialog: true,
                          builder: (_) => StoryViewerScreen(groups: storyGroups, initialGroup: storyIdx),
                        ))
                        .then((_) => ref.invalidate(storiesProvider)),
                child: _ListAvatar(
                  label: conv.displayTitle(myId),
                  group: conv.isGroup,
                  online: conv.peerOnline(myId),
                // Group → its uploaded photo; DM → the peer's avatar (a full
                // /users/{id}/avatar URL the server sets on upload, else null).
                  imageUrl: conv.isGroup
                      ? (conv.hasAvatar ? ref.read(apiClientProvider).groupAvatarUrl(conv.id) : null)
                      : conv.other(myId)?.avatarUrl,
                  hasStory: storyIdx >= 0,
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Container(
                  padding: const EdgeInsets.only(right: 14, top: 5),
                  // No hairline between rows: the avatar column already gives
                  // the list its rhythm, and Telegram leaves it out.
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          // Expanded, not Flexible + Spacer. Flexible defaults to
                          // flex 1 and so did the Spacer, so the two split the
                          // free space evenly and the timestamp landed wherever
                          // half-the-slack happened to fall — a different x for
                          // every row, and only long titles pushed it to the
                          // edge. One Expanded takes all the slack, so the dates
                          // line up in a column.
                          Expanded(
                            child: Row(
                              children: [
                                Flexible(child: Text(conv.displayTitle(myId), maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(17, color: Tg.title, weight: FontWeight.w600))),
                                // Muted has been settable all along without ever
                                // showing on the list, so muting a chat looked
                                // like it had not taken.
                                if (conv.muted) ...[
                                  const SizedBox(width: 5),
                                  const Icon(Icons.volume_off_rounded, size: 15, color: Color(0xFFA8A8AC)),
                                ],
                              ],
                            ),
                          ),
                          const SizedBox(width: 8),
                          if (tick != ChatRowTick.none) ...[
                            Icon(tick == ChatRowTick.seen ? Icons.done_all_rounded : Icons.done_rounded,
                                size: 16, color: tick == ChatRowTick.seen ? Tg.accent : const Color(0xFFA8A8AC)),
                            const SizedBox(width: 4),
                          ],
                          // Pin and date share one chip: two separate marks in
                          // the same corner competed for the same glance.
                          _DateChipCorner(pinned: conv.pinned, label: _clock(conv.lastMessageAt)),
                        ],
                      ),
                      const SizedBox(height: 3),
                      Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          if (preview.icon != null && typingLabel == null)
                            Padding(
                              padding: const EdgeInsets.only(top: 2, right: 4),
                              child: Icon(preview.icon, size: 16, color: preview.descriptor ? Tg.accent : Tg.message),
                            ),
                          Expanded(
                            child: Text.rich(
                              TextSpan(children: [
                                // The speaker prefix is dropped while typing:
                                // the label already names them, and "Sumit:
                                // Sumit is typing…" is what keeping it gives.
                                if (speaker.isNotEmpty && typingLabel == null)
                                  TextSpan(text: '$speaker: ', style: tgText(15, color: Tg.accent, weight: FontWeight.w500, height: 1.25)),
                                TextSpan(
                                  text: typingLabel ?? preview.text,
                                  // A description of the message is tinted; the
                                  // message's own words are not. The reader can
                                  // tell "Photo" from someone typing "Photo".
                                  style: tgText(15,
                                      color: typingLabel != null || preview.descriptor ? Tg.accent : Tg.message,
                                      weight: FontWeight.w400,
                                      height: 1.25),
                                ),
                              ]),
                              maxLines: 2,
                              overflow: TextOverflow.ellipsis,
                            ),
                          ),
                          if (conv.unread > 0) ...[
                            const SizedBox(width: 8),
                            Container(
                              margin: const EdgeInsets.only(top: 1),
                              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
                              constraints: const BoxConstraints(minWidth: 22, minHeight: 22),
                              alignment: Alignment.center,
                              // Muted chats get a grey badge. A muted chat that
                              // still shouts in the accent colour is the same
                              // failure as not showing the mute at all.
                              decoration: BoxDecoration(
                                color: conv.muted ? const Color(0xFFB6B8BD) : Tg.badgeBlue,
                                borderRadius: BorderRadius.circular(11),
                              ),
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
                final messenger = ScaffoldMessenger.of(context);
                Navigator.pop(ctx);
                try {
                  await ref.read(apiClientProvider).pinConversation(conv.id, !conv.pinned);
                } catch (e) {
                  // The plan cap answers with a 409 naming the limit; showing it
                  // is the difference between "you have pinned the maximum" and
                  // a button that silently does nothing.
                  messenger.showSnackBar(SnackBar(content: Text(apiErrorMessage(e, fallback: 'Could not pin this chat'))));
                }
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
    // A month name, not d/m/y — numeric dates flip meaning across locales and
    // take longer to read than the thing they replaced.
    return DateFormat(t.year == now.year ? 'MMM d' : 'MMM d, y').format(t);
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
      final res = await ref.read(apiClientProvider).joinChannelByToken(token);
      ref.invalidate(myChannelsProvider);
      if (context.mounted) {
        if (res.pending) {
          // Approval-gated channel — request queued, not yet a member. Tell the
          // user rather than trying (and failing) to open the channel.
          ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
            content: Text('Request sent — the channel admin will review it')));
        } else if (res.channel != null) {
          await Navigator.of(context).push(MaterialPageRoute(builder: (_) => ChannelViewScreen(channelId: res.channel!.id)));
          ref.invalidate(myChannelsProvider);
        }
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
          padding: const EdgeInsets.only(bottom: 88),
          children: [
            Material(
              color: Tg.listBg,
              child: InkWell(
                onTap: () => _joinWithLink(context, ref),
                child: Container(
                  padding: const EdgeInsets.fromLTRB(16, 13, 16, 13),
                  decoration: BoxDecoration(border: Border(bottom: BorderSide(color: Tg.separator, width: 0.6))),
                  child: Row(children: [
                    Icon(Icons.link_rounded, color: Tg.accent, size: 22),
                    const SizedBox(width: 14),
                    Expanded(child: Text('Join with invite link', style: tgText(16, color: Tg.accent, weight: FontWeight.w500))),
                  ]),
                ),
              ),
            ),
            const _ChannelsHeader('MY CHANNELS'),
            mine.when(
              loading: () => Padding(padding: EdgeInsets.all(20), child: Center(child: CircularProgressIndicator(color: Tg.accent))),
              error: (e, _) => Padding(padding: const EdgeInsets.fromLTRB(16, 4, 16, 4), child: Text('Could not load', style: tgText(13, color: Tg.subtitle))),
              data: (list) {
                final hidden = ref.watch(hiddenChannelsProvider);
                final active = list.where((c) => !c.archived && !hidden.contains(c.id)).toList();
                final archived = list.where((c) => c.archived && !hidden.contains(c.id)).toList();
                if (active.isEmpty && archived.isEmpty) {
                  return Padding(padding: const EdgeInsets.fromLTRB(16, 4, 16, 8), child: Text('Tap the pencil to create a channel.', style: tgText(15, color: Tg.subtitle)));
                }
                return Column(children: [
                  if (archived.isNotEmpty) _ArchivedChannelsEntry(items: archived),
                  for (var i = 0; i < active.length; i++) _ChannelRow(channel: active[i], last: i == active.length - 1, swipeArchive: true),
                ]);
              },
            ),
            const _ChannelsHeader('DISCOVER'),
            discover.when(
              loading: () => Padding(padding: EdgeInsets.all(20), child: Center(child: CircularProgressIndicator(color: Tg.accent))),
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

/// Entry row at the top of MY CHANNELS that opens the archived channels list.
class _ArchivedChannelsEntry extends StatelessWidget {
  final List<Channel> items;
  const _ArchivedChannelsEntry({required this.items});

  @override
  Widget build(BuildContext context) {
    final preview = items.isNotEmpty ? items.first.title : '';
    return Material(
      color: Tg.listBg,
      child: InkWell(
        onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const ArchivedChannelsScreen())),
        child: Container(
          padding: const EdgeInsets.fromLTRB(12, 8, 14, 8),
          decoration: BoxDecoration(border: Border(bottom: BorderSide(color: Tg.separator, width: 0.6))),
          child: Row(
            children: [
              Container(
                width: 48,
                height: 48,
                alignment: Alignment.center,
                decoration: BoxDecoration(color: Tg.muteGray, borderRadius: BorderRadius.circular(14)),
                child: const Icon(Icons.archive_rounded, color: Colors.white, size: 26),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('Archived Channels', style: tgText(17, color: Tg.title, weight: FontWeight.w600)),
                    const SizedBox(height: 2),
                    Text(preview, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(15, color: Tg.message)),
                  ],
                ),
              ),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
                constraints: const BoxConstraints(minWidth: 22, minHeight: 22),
                alignment: Alignment.center,
                decoration: BoxDecoration(color: Tg.muteGray, borderRadius: BorderRadius.circular(11)),
                child: Text('${items.length}', style: tgText(13.5, color: Colors.white, weight: FontWeight.w600, letterSpacing: 0)),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Archived channels. Swipe a row to unarchive it (moves it back to the list).
class ArchivedChannelsScreen extends ConsumerWidget {
  const ArchivedChannelsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final hidden = ref.watch(hiddenChannelsProvider);
    final archived = (ref.watch(myChannelsProvider).asData?.value ?? const <Channel>[])
        .where((c) => c.archived && !hidden.contains(c.id))
        .toList();
    return Scaffold(
      backgroundColor: Tg.listBg,
      appBar: AppBar(
        backgroundColor: Tg.barBg,
        elevation: 0,
        scrolledUnderElevation: 0,
        leading: IconButton(icon: Icon(Icons.arrow_back, color: Tg.title), onPressed: () => Navigator.pop(context)),
        title: Text('Archived Channels', style: tgText(17, color: Tg.title, weight: FontWeight.w600)),
      ),
      body: archived.isEmpty
          ? Center(child: Text('No archived channels', style: tgText(15, color: Tg.subtitle)))
          : ListView.builder(
              itemCount: archived.length,
              itemBuilder: (_, i) => _ChannelRow(
                channel: archived[i],
                last: i == archived.length - 1,
                swipeArchive: true,
                onUnarchive: () => _archiveChannel(context, ref, archived[i], archive: false),
              ),
            ),
    );
  }
}

class _ChannelRow extends ConsumerWidget {
  final Channel channel;
  final bool last;
  final bool swipeArchive; // MY CHANNELS rows swipe to archive; DISCOVER rows don't
  final VoidCallback? onUnarchive; // archived list: explicit unarchive button
  const _ChannelRow({required this.channel, required this.last, this.swipeArchive = false, this.onUnarchive});

  /// This channel's live story: the viewer's group list, plus this channel's
  /// index into it (-1 when it has none).
  ///
  /// Both come from one call because the index is only meaningful against the
  /// list it was resolved from — resolving against the unfiltered provider and
  /// then opening a filtered list steps onto a different channel's story.
  ({List<StoryGroup> groups, int index}) _story(WidgetRef ref) {
    final groups = (ref.watch(storiesProvider).asData?.value ?? const <StoryGroup>[])
        .where((g) => !g.isSelf)
        .toList();
    return (groups: groups, index: groups.indexWhere((g) => g.isChannel && g.channelId == channel.id));
  }

  // The channel's uploaded photo when set, else the identity gradient + type icon.
  //
  // [hasStory] rings it, exactly as a person's avatar is ringed. Channel stories
  // previously had no surface anywhere in the app: they were posted, stored and
  // served, and then filtered out of the only list that draws rings.
  Widget _channelAvatar(WidgetRef ref, List<Color> grad, {bool hasStory = false}) {
    final d = hasStory ? 45.0 : 54.0;
    final fallback = Container(
      width: d,
      height: d,
      alignment: Alignment.center,
      decoration: BoxDecoration(shape: BoxShape.circle, gradient: LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: grad)),
      child: Icon(channel.isPublic ? Icons.campaign_rounded : Icons.lock_rounded, color: Colors.white, size: 24),
    );
    final avatar = !channel.hasAvatar
        ? fallback
        : ClipOval(
            child: CachedNetworkImage(
              imageUrl: '${ref.read(apiClientProvider).channelAvatarUrl(channel.id)}?v=${channel.avatarVersion ?? ''}',
              width: d,
              height: d,
              fit: BoxFit.cover,
              placeholder: (_, _) => fallback,
              errorWidget: (_, _, _) => fallback,
            ),
          );
    if (!hasStory) return avatar;
    // Ring drawn outside the picture so rows stay aligned with and without one.
    return Container(
      width: 54,
      height: 54,
      alignment: Alignment.center,
      padding: const EdgeInsets.all(2.5),
      decoration: BoxDecoration(shape: BoxShape.circle, border: Border.all(color: Tg.accent, width: 2.4)),
      child: avatar,
    );
  }

  // Long-press a channel row → delete (owner) or leave (everyone else), matching
  // the delete/leave menu on 1:1 and group chats.
  Future<void> _channelMenu(BuildContext context, WidgetRef ref) async {
    final isOwner = channel.myRole == 'owner';
    final action = await showModalBottomSheet<String>(
      context: context,
      backgroundColor: Colors.white,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(16))),
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const SizedBox(height: 8),
            ListTile(
              leading: Icon(isOwner ? Icons.delete_outline_rounded : Icons.logout_rounded, color: Tg.destructive),
              title: Text(isOwner ? 'Delete channel' : 'Leave channel', style: tgText(16, color: Tg.destructive, letterSpacing: 0)),
              onTap: () => Navigator.pop(ctx, isOwner ? 'delete' : 'leave'),
            ),
          ],
        ),
      ),
    );
    if (action == null || !context.mounted) return;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: Colors.white,
        title: Text(isOwner ? 'Delete channel?' : 'Leave channel?', style: tgText(17, color: Tg.title, weight: FontWeight.w600, letterSpacing: 0)),
        content: Text(
          isOwner
              ? 'This permanently deletes the channel and all its posts for everyone. This can\'t be undone.'
              : 'You\'ll stop receiving posts from ${channel.title}.',
          style: tgText(14, color: Tg.subtitle, letterSpacing: 0),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text('Cancel', style: tgText(15, color: Tg.accent, letterSpacing: 0))),
          TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text(isOwner ? 'Delete' : 'Leave', style: tgText(15, color: Tg.destructive, weight: FontWeight.w600, letterSpacing: 0))),
        ],
      ),
    );
    if (confirmed != true || !context.mounted) return;
    final messenger = ScaffoldMessenger.of(context);
    final api = ref.read(apiClientProvider);
    try {
      if (isOwner) {
        await api.deleteChannel(channel.id);
      } else {
        await api.unsubscribeChannel(channel.id);
      }
      ref.invalidate(myChannelsProvider);
      messenger.showSnackBar(SnackBar(content: Text(isOwner ? 'Channel deleted' : 'Left channel')));
    } catch (_) {
      messenger.showSnackBar(SnackBar(content: Text(isOwner ? 'Could not delete channel' : 'Could not leave channel')));
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final grad = Tg.avatarGradient(channel.title);
    final sel = ref.watch(selectedChannelsProvider);
    final selecting = sel.isNotEmpty;
    final isSel = sel.contains(channel.id);
    final row = Material(
      color: isSel ? Tg.accent.withValues(alpha: 0.10) : Tg.listBg,
      child: InkWell(
        onTap: selecting
            ? () => ref.read(selectedChannelsProvider.notifier).toggle(channel.id)
            : () async {
                await Navigator.of(context).push(MaterialPageRoute(builder: (_) => ChannelViewScreen(channelId: channel.id)));
                ref.invalidate(myChannelsProvider);
              },
        onLongPress: () => ref.read(selectedChannelsProvider.notifier).select(channel.id),
        child: Padding(
          padding: const EdgeInsets.only(left: 13, top: 8, bottom: 8),
          child: Row(
            children: [
              if (selecting)
                Padding(
                  padding: const EdgeInsets.only(right: 8),
                  child: Icon(isSel ? Icons.check_circle_rounded : Icons.radio_button_unchecked_rounded,
                      color: isSel ? Tg.accent : Tg.muteGray, size: 22),
                ),
              // The ring shipped without a tap target, so channel stories drew a
              // ring that did nothing. Tapping the avatar opens the viewer;
              // tapping anywhere else on the row still opens the channel.
              Builder(builder: (_) {
                final story = _story(ref);
                final avatar = _channelAvatar(ref, grad, hasStory: story.index >= 0);
                if (story.index < 0 || selecting) return avatar;
                return GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: () => Navigator.of(context)
                      .push(MaterialPageRoute(
                        fullscreenDialog: true,
                        builder: (_) => StoryViewerScreen(groups: story.groups, initialGroup: story.index),
                      ))
                      .then((_) => ref.invalidate(storiesProvider)),
                  child: avatar,
                );
              }),
              const SizedBox(width: 12),
              Expanded(
                child: Container(
                  padding: const EdgeInsets.only(right: 12),
                  // No hairline, matching the conversation rows — the avatar
                  // column gives the list its rhythm. One list, one rule.

                  child: Padding(
                    padding: const EdgeInsets.only(top: 4, bottom: 12),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            if (!channel.isPublic) ...[
                              Icon(Icons.lock_outline_rounded, size: 14, color: Tg.subtitle),
                              const SizedBox(width: 3),
                            ],
                            Expanded(child: Text(channel.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(17, color: Tg.title, weight: FontWeight.w600))),
                            // The pin shows on the row, or setting it would look
                            // like nothing happened — the same mistake muting
                            // made on the chat list until recently.
                            if (channel.pinned) ...[
                              const SizedBox(width: 6),
                              const Icon(Icons.push_pin_rounded, size: 14, color: Color(0xFFA8A8AC)),
                            ],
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
              if (onUnarchive != null)
                IconButton(
                  icon: Icon(Icons.unarchive_rounded, color: Tg.accent),
                  tooltip: 'Unarchive',
                  onPressed: onUnarchive,
                ),
            ],
          ),
        ),
      ),
    );
    if (!swipeArchive) return row;
    // Swipe right → archive (or unarchive), matching the chats list.
    return Dismissible(
      key: ValueKey('arch_ch_${channel.id}'),
      direction: selecting ? DismissDirection.none : DismissDirection.startToEnd,
      onDismissed: (_) => _archiveChannel(context, ref, channel, archive: !channel.archived),
      background: Container(
        color: Tg.accent,
        alignment: Alignment.centerLeft,
        padding: const EdgeInsets.only(left: 24),
        child: Icon(channel.archived ? Icons.unarchive_rounded : Icons.archive_rounded, color: Colors.white, size: 26),
      ),
      child: row,
    );
  }
}

/// A 54px Telegram identity-tinted avatar with an optional online dot. When
/// [imageUrl] is set (e.g. a group's uploaded photo) it shows that image,
/// falling back to the identity-tinted initial while loading or on error.
class _ListAvatar extends StatelessWidget {
  final String label;
  final bool group;
  final bool online;
  final String? imageUrl;

  /// Draws the unseen-story ring around the avatar (Telegram/Instagram). The
  /// ring replaces the separate stories row: a story belongs to the person, so
  /// it reads better on their face than as a second list competing with the
  /// chats for the top of the screen.
  final bool hasStory;
  const _ListAvatar({required this.label, this.group = false, this.online = false, this.imageUrl, this.hasStory = false});
  @override
  Widget build(BuildContext context) {
    final d = hasStory ? 44.0 : 54.0; // ring + padding occupies the difference
    final fallback = TgAvatar(label: label, size: d, icon: group ? Icons.group_rounded : null);
    final avatar = (imageUrl != null && imageUrl!.isNotEmpty)
        ? ClipOval(
            child: CachedNetworkImage(
              imageUrl: imageUrl!,
              width: d,
              height: d,
              fit: BoxFit.cover,
              placeholder: (_, _) => fallback,
              errorWidget: (_, _, _) => fallback,
            ),
          )
        : fallback;
    // The ring is drawn OUTSIDE the 54px avatar, so adding one never resizes
    // the picture and rows with and without a story stay aligned.
    final ringed = !hasStory
        ? avatar
        : Container(
            padding: const EdgeInsets.all(2.5),
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              border: Border.all(color: Tg.accent, width: 2.4),
            ),
            child: avatar,
          );
    return SizedBox(
      width: 54,
      height: 54,
      child: Stack(
        children: [
          Center(child: ringed),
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

/// The row's top-right corner: the timestamp, with the pin folded in when the
/// chat is pinned.
///
/// A bare pin glyph beside a bare timestamp put two unrelated marks in the same
/// two centimetres, both grey, both small. One chip reads as one fact.
class _DateChipCorner extends StatelessWidget {
  final bool pinned;
  final String label;
  const _DateChipCorner({required this.pinned, required this.label});

  @override
  Widget build(BuildContext context) {
    final text = Text(label,
        style: tgText(15, color: const Color(0xFFA8A8AC), weight: FontWeight.w400, letterSpacing: 0));
    if (!pinned) return text;
    return Container(
      padding: const EdgeInsets.fromLTRB(6, 1, 7, 2),
      decoration: BoxDecoration(color: Tg.separator.withValues(alpha: 0.55), borderRadius: BorderRadius.circular(11)),
      child: Row(mainAxisSize: MainAxisSize.min, children: [
        const Icon(Icons.push_pin_rounded, size: 13, color: Color(0xFF8A8A8E)),
        const SizedBox(width: 3),
        text,
      ]),
    );
  }
}

/// The display name of [senderId] within [conv], or '' when unknown.
String _nameOf(Conversation conv, String senderId) {
  final hit = conv.members.where((m) => m.id == senderId);
  return hit.isEmpty ? '' : hit.first.name;
}

/// The header's own-avatar button: opens your profile, or your story when you
/// have one live.
class _MyAvatarButton extends ConsumerWidget {
  const _MyAvatarButton();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final me = ref.watch(sessionProvider).user;
    final groups = ref.watch(storiesProvider).asData?.value ?? const <StoryGroup>[];
    final mine = groups.indexWhere((g) => g.isSelf);
    final avatar = TgAvatar(
      label: me?.displayName ?? '',
      imageUrl: me?.avatarUrl,
      size: mine >= 0 ? 32 : 38,
    );
    return GestureDetector(
      onTap: () {
        if (mine >= 0) {
          Navigator.of(context)
              .push(MaterialPageRoute(
                fullscreenDialog: true,
                builder: (_) => StoryViewerScreen(groups: groups, initialGroup: mine),
              ))
              .then((_) => ref.invalidate(storiesProvider));
        } else {
          chatComposeAction(context, ref, 'story');
        }
      },
      child: mine < 0
          ? avatar
          : Container(
              width: 38,
              height: 38,
              alignment: Alignment.center,
              padding: const EdgeInsets.all(2),
              decoration: BoxDecoration(shape: BoxShape.circle, border: Border.all(color: Tg.accent, width: 2)),
              child: avatar,
            ),
    );
  }
}
