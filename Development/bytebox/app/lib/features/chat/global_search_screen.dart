// Unified Telegram-style search: one bar across Chats, Channels, People,
// Messages, Channel posts, and public-channel discovery. Chats + the caller's
// own channels are filtered client-side from already-loaded lists (instant);
// people/messages/posts/public-channels come from GET /v1/search/global
// (debounced). Recent searches are kept locally.
import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../core/session.dart';
import 'channel_view_screen.dart';
import 'chat_thread_screen.dart';
import 'realtime.dart';
import 'tg_theme.dart';
import 'user_profile_screen.dart';
import '../notifications/push_ask.dart';

const _recentKey = 'global_search_recents';
const _peersKey = 'global_search_peers';

class GlobalSearchScreen extends ConsumerStatefulWidget {
  const GlobalSearchScreen({super.key});
  @override
  ConsumerState<GlobalSearchScreen> createState() => _GlobalSearchScreenState();
}

class _GlobalSearchScreenState extends ConsumerState<GlobalSearchScreen> {
  final _controller = TextEditingController();
  final _storage = const FlutterSecureStorage();
  Timer? _debounce;
  String _q = '';
  Map<String, dynamic>? _remote;
  bool _loading = false;
  List<String> _recents = [];
  List<Map<String, dynamic>> _peers = []; // recently-opened people/channels
  final Map<String, String> _joinState = {}; // channelId → requested | joined
  String _tab = 'all'; // category filter
  List _mediaItems = const [];
  bool _mediaLoading = false;

  @override
  void initState() {
    super.initState();
    _loadRecents();
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _controller.dispose();
    super.dispose();
  }

  Future<void> _loadRecents() async {
    final raw = await _storage.read(key: _recentKey);
    final praw = await _storage.read(key: _peersKey);
    if (!mounted) return;
    setState(() {
      if (raw != null) _recents = raw.split('\n').where((e) => e.isNotEmpty).toList();
      if (praw != null) {
        try {
          _peers = (jsonDecode(praw) as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
        } catch (_) {}
      }
    });
  }

  Future<void> _saveRecent(String q) async {
    q = q.trim();
    if (q.length < 2) return;
    _recents.remove(q);
    _recents.insert(0, q);
    if (_recents.length > 8) _recents = _recents.sublist(0, 8);
    await _storage.write(key: _recentKey, value: _recents.join('\n'));
  }

  Future<void> _savePeer(Map<String, dynamic> p) async {
    _peers.removeWhere((e) => e['id'] == p['id']);
    _peers.insert(0, p);
    if (_peers.length > 12) _peers = _peers.sublist(0, 12);
    await _storage.write(key: _peersKey, value: jsonEncode(_peers));
  }

  void _openPeer(Map<String, dynamic> p) {
    if (p['type'] == 'channel') {
      _open(ChannelViewScreen(channelId: p['id'] as String));
    } else {
      _open(UserProfileScreen(userId: p['id'] as String));
    }
  }

  void _onChanged(String v) {
    setState(() => _q = v.trim());
    _debounce?.cancel();
    if (_mediaType(_tab) != null) {
      _debounce = Timer(const Duration(milliseconds: 300), _runMedia);
      return;
    }
    if (_q.length < 2) {
      setState(() => _remote = null);
      return;
    }
    _debounce = Timer(const Duration(milliseconds: 300), _runRemote);
  }

  Future<void> _runRemote() async {
    final q = _q;
    setState(() => _loading = true);
    try {
      final res = await ref.read(apiClientProvider).globalSearch(q);
      if (mounted && _q == q) setState(() => _remote = res);
    } catch (_) {/* keep prior */} finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  String? _mediaType(String tab) {
    switch (tab) {
      case 'media':
        return 'media';
      case 'files':
        return 'files';
      case 'music':
      case 'voice':
        return 'audio';
      case 'links':
        return 'links';
    }
    return null;
  }

  Future<void> _runMedia() async {
    final type = _mediaType(_tab);
    if (type == null) return;
    setState(() => _mediaLoading = true);
    try {
      final res = await ref.read(apiClientProvider).searchMedia(type, _q);
      if (mounted) setState(() => _mediaItems = (res['items'] as List?) ?? const []);
    } catch (_) {/* keep */} finally {
      if (mounted) setState(() => _mediaLoading = false);
    }
  }

  void _open(Widget page, {String? remember}) {
    if (remember != null) _saveRecent(remember);
    Navigator.of(context).push(MaterialPageRoute(builder: (_) => page));
  }

  Future<void> _joinChannel(Channel c) async {
    setState(() => _joinState[c.id] = c.joinApproval ? 'requested' : 'joined');
    try {
      await ref.read(apiClientProvider).subscribeChannel(c.id);
      if (!c.joinApproval) ref.invalidate(myChannelsProvider);
      // Same high-intent moment as the channel screen's own join button — this
      // is just the other way in. Only fires while permission is unsettled.
      if (mounted && !c.joinApproval) {
        unawaited(PushAsk.maybeAsk(context, ref, trigger: PushAskTrigger.channelFollowed));
      }
    } catch (_) {
      if (mounted) {
        setState(() => _joinState.remove(c.id));
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not join channel')));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final myId = ref.watch(sessionProvider).user?.id ?? '';
    final convs = ref.watch(conversationsProvider).asData?.value ?? const <Conversation>[];
    final myChans = ref.watch(myChannelsProvider).asData?.value ?? const <Channel>[];
    final has = _q.length >= 2;
    final ql = _q.toLowerCase();

    // Instant, client-side.
    final chatHits = !has ? const <Conversation>[] : convs.where((c) => c.displayTitle(myId).toLowerCase().contains(ql)).take(6).toList();
    final chanHits = !has ? const <Channel>[] : myChans.where((c) => c.title.toLowerCase().contains(ql) || (c.handle ?? '').toLowerCase().contains(ql)).take(6).toList();

    // Backend buckets.
    final users = (_remote?['users'] as List?) ?? const [];
    final messages = (_remote?['messages'] as List?) ?? const [];
    final posts = (_remote?['channel_posts'] as List?) ?? const [];
    final subIds = myChans.map((c) => c.id).toSet();
    final publicChans = (((_remote?['public_channels'] as List?) ?? const [])
        .map((e) => Channel.fromJson((e as Map).cast<String, dynamic>()))
        .where((c) => !subIds.contains(c.id))
        .toList());

    final sections = <Widget>[];
    void section(String tab, String title, List<Widget> rows) {
      if (_tab != 'all' && _tab != tab) return;
      if (rows.isEmpty) return;
      sections.add(Padding(
        padding: const EdgeInsets.fromLTRB(16, 14, 16, 4),
        child: Text(title.toUpperCase(), style: tgText(12.5, color: Tg.sectionText, weight: FontWeight.w600)),
      ));
      sections.addAll(rows);
    }

    if (has) {
      section('chats', 'Chats', [for (final c in chatHits) _row(leading: TgAvatar(label: c.displayTitle(myId), size: 44, imageUrl: c.isGroup ? (c.hasAvatar ? ref.read(apiClientProvider).groupAvatarUrl(c.id) : null) : c.other(myId)?.avatarUrl), title: c.displayTitle(myId), subtitle: c.isGroup ? 'Group' : 'Direct message', onTap: () => _open(ChatThreadScreen(conversation: c), remember: _q))]);
      section('channels', 'Channels', [for (final c in chanHits) _row(leading: TgAvatar(label: c.title, size: 44, icon: Icons.campaign_rounded), title: c.title, subtitle: '${c.subscribers} subscriber${c.subscribers == 1 ? '' : 's'}', onTap: () => _open(ChannelViewScreen(channelId: c.id), remember: _q))]);
      section('people', 'People', [for (final u in users) _userRow(u as Map)]);
      section('messages', 'Messages', [for (final m in messages) _messageRow(m as Map, convs)]);
      section('posts', 'Channel posts', [for (final p in posts) _postRow(p as Map)]);
      section('channels', 'Public channels', [for (final c in publicChans) _publicChannelRow(c)]);
    }

    return Scaffold(
      backgroundColor: Colors.white,
      appBar: AppBar(
        backgroundColor: Tg.barBg,
        surfaceTintColor: Tg.barBg,
        elevation: 0.5,
        titleSpacing: 0,
        title: TextField(
          controller: _controller,
          autofocus: true,
          textInputAction: TextInputAction.search,
          onChanged: _onChanged,
          style: tgText(16.5, color: Tg.title, letterSpacing: 0),
          decoration: InputDecoration(
            hintText: 'Search',
            hintStyle: tgText(16.5, color: Tg.searchText, letterSpacing: 0),
            border: InputBorder.none,
            suffixIcon: _q.isEmpty
                ? null
                : IconButton(icon: Icon(Icons.close_rounded, color: Tg.subtitle), onPressed: () {
                    _controller.clear();
                    _onChanged('');
                  }),
          ),
        ),
        bottom: _loading ? const PreferredSize(preferredSize: Size.fromHeight(2), child: LinearProgressIndicator(minHeight: 2)) : null,
      ),
      body: Column(children: [
        _tabBar(),
        Expanded(
          child: _mediaType(_tab) != null
              ? ((_mediaItems.isEmpty && !_mediaLoading)
                  ? _empty()
                  : ListView(children: [for (final m in _mediaItems) _mediaRow(m as Map)]))
              : (!has ? _recentsView() : (sections.isEmpty && !_loading ? _empty() : ListView(children: sections))),
        ),
      ]),
    );
  }

  Widget _recentsView() {
    if (_recents.isEmpty && _peers.isEmpty) {
      return Center(child: Text('Search chats, channels, people, and messages', style: tgText(15, color: Tg.subtitle)));
    }
    return ListView(children: [
      if (_peers.isNotEmpty) _peersRow(),
      if (_recents.isNotEmpty) ...[
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 8, 4),
          child: Row(children: [
            Text('RECENT', style: tgText(12.5, color: Tg.sectionText, weight: FontWeight.w600)),
            const Spacer(),
            TextButton(
              onPressed: () async {
                await _storage.delete(key: _recentKey);
                await _storage.delete(key: _peersKey);
                setState(() {
                  _recents = [];
                  _peers = [];
                });
              },
              child: Text('Clear All', style: tgText(14, color: Tg.accent)),
            ),
          ]),
        ),
        for (final r in _recents)
          ListTile(
            leading: Icon(Icons.history_rounded, color: Tg.subtitle),
            title: Text(r, style: tgText(16, color: Tg.title, letterSpacing: 0)),
            onTap: () {
              _controller.text = r;
              _onChanged(r);
            },
          ),
      ],
    ]);
  }

  Widget _peersRow() {
    return SizedBox(
      height: 96,
      child: ListView(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
        children: [
          for (final p in _peers)
            GestureDetector(
              onTap: () => _openPeer(p),
              child: SizedBox(
                width: 68,
                child: Column(children: [
                  TgAvatar(label: (p['name'] as String?) ?? '?', size: 54, imageUrl: p['avatar'] as String?, icon: p['type'] == 'channel' ? Icons.campaign_rounded : null),
                  const SizedBox(height: 4),
                  Text((p['name'] as String?) ?? '', maxLines: 1, overflow: TextOverflow.ellipsis, textAlign: TextAlign.center, style: tgText(12, color: Tg.title, letterSpacing: 0)),
                ]),
              ),
            ),
        ],
      ),
    );
  }

  Widget _empty() => Padding(
        padding: const EdgeInsets.symmetric(vertical: 60),
        child: Text('No results for "$_q"', textAlign: TextAlign.center, style: tgText(15, color: Tg.subtitle)),
      );

  Widget _tabBar() {
    const tabs = [('all', 'All'), ('chats', 'Chats'), ('channels', 'Channels'), ('people', 'People'), ('messages', 'Messages'), ('posts', 'Posts'), ('media', 'Media'), ('files', 'Files'), ('music', 'Music'), ('voice', 'Voice'), ('links', 'Links')];
    return SizedBox(
      height: 48,
      child: ListView(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
        children: [
          for (final t in tabs)
            Padding(
              padding: const EdgeInsets.only(right: 8),
              child: GestureDetector(
                onTap: () {
                  setState(() => _tab = t.$1);
                  if (_mediaType(t.$1) != null) _runMedia();
                },
                child: Container(
                  alignment: Alignment.center,
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  decoration: BoxDecoration(
                    color: _tab == t.$1 ? Tg.accent.withValues(alpha: 0.12) : Tg.searchBg,
                    borderRadius: BorderRadius.circular(16),
                  ),
                  child: Text(t.$2,
                      style: tgText(14, color: _tab == t.$1 ? Tg.accent : Tg.subtitle, weight: _tab == t.$1 ? FontWeight.w600 : FontWeight.w500, letterSpacing: 0)),
                ),
              ),
            ),
        ],
      ),
    );
  }

  Widget _row({required Widget leading, required String title, String? subtitle, Widget? trailing, VoidCallback? onTap}) {
    return InkWell(
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
        child: Row(children: [
          leading,
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              _hl(title, tgText(16, color: Tg.title, weight: FontWeight.w500, letterSpacing: 0)),
              if (subtitle != null && subtitle.isNotEmpty) ...[
                const SizedBox(height: 2),
                _hl(subtitle, tgText(13.5, color: Tg.message, letterSpacing: 0)),
              ],
            ]),
          ),
          if (trailing != null) trailing,
        ]),
      ),
    );
  }

  Widget _userRow(Map u) {
    final name = (u['display_name'] as String?) ?? '';
    final uname = (u['username'] as String?) ?? '';
    return _row(
      leading: TgAvatar(label: name.isNotEmpty ? name : uname, size: 44, imageUrl: u['avatar_url'] as String?),
      title: name.isNotEmpty ? name : '@$uname',
      subtitle: uname.isNotEmpty ? '@$uname' : null,
      onTap: () {
        _savePeer({'id': u['id'], 'name': name.isNotEmpty ? name : uname, 'avatar': u['avatar_url'], 'type': 'user'});
        _open(UserProfileScreen(userId: u['id'] as String), remember: _q);
      },
    );
  }

  Widget _messageRow(Map m, List<Conversation> convs) {
    final cid = m['conversation_id'] as String?;
    final title = (m['title'] as String?) ?? ((m['kind'] == 'group') ? 'Group' : 'Direct message');
    Conversation? conv;
    for (final c in convs) {
      if (c.id == cid) {
        conv = c;
        break;
      }
    }
    return _row(
      leading: TgAvatar(label: title, size: 44, icon: Icons.chat_bubble_outline_rounded),
      title: title,
      subtitle: (m['body'] as String?) ?? '',
      onTap: conv == null ? null : () => _open(ChatThreadScreen(conversation: conv!), remember: _q),
    );
  }

  Widget _postRow(Map p) {
    return _row(
      leading: TgAvatar(label: (p['channel_title'] as String?) ?? '#', size: 44, icon: Icons.campaign_rounded),
      title: (p['channel_title'] as String?) ?? 'Channel',
      subtitle: (p['body'] as String?) ?? '',
      onTap: () => _open(ChannelViewScreen(channelId: p['channel_id'] as String), remember: _q),
    );
  }

  Widget _publicChannelRow(Channel c) {
    return _row(
      leading: TgAvatar(label: c.title, size: 44, icon: Icons.campaign_rounded),
      title: c.title,
      subtitle: c.about.isNotEmpty ? c.about : '${c.subscribers} subscriber${c.subscribers == 1 ? '' : 's'}${c.handle != null ? ' · @${c.handle}' : ''}',
      trailing: Builder(builder: (_) {
        final st = _joinState[c.id];
        final done = st != null;
        final label = st == 'requested' ? 'Requested' : st == 'joined' ? 'Joined' : (c.joinApproval ? 'Request' : 'Join');
        return GestureDetector(
          onTap: done ? null : () => _joinChannel(c),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
            decoration: BoxDecoration(
              color: done ? Tg.separator : Tg.accent.withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(14),
            ),
            child: Text(label, style: tgText(13, color: done ? Tg.subtitle : Tg.accent, weight: FontWeight.w600, letterSpacing: 0)),
          ),
        );
      }),
      onTap: () => _open(ChannelViewScreen(channelId: c.id), remember: _q),
    );
  }

  Widget _mediaRow(Map m) {
    final kind = (m['file_kind'] as String?) ?? '';
    final IconData icon;
    if (kind == 'image' || kind == 'video') {
      icon = Icons.perm_media_outlined;
    } else if (kind == 'audio') {
      icon = Icons.music_note_rounded;
    } else if (kind == 'doc' || kind == 'archive' || kind == 'other') {
      icon = Icons.insert_drive_file_outlined;
    } else {
      icon = Icons.link_rounded;
    }
    final name = (m['file_name'] as String?) ?? '';
    final body = (m['body'] as String?) ?? '';
    final title = name.isNotEmpty ? name : (body.isNotEmpty ? body : 'Message');
    final convTitle = (m['conv_title'] as String?) ?? ((m['conv_kind'] == 'group') ? 'Group' : 'Direct message');
    final cid = m['conversation_id'] as String?;
    Conversation? conv;
    for (final c in ref.read(conversationsProvider).asData?.value ?? const <Conversation>[]) {
      if (c.id == cid) {
        conv = c;
        break;
      }
    }
    return _row(
      leading: Container(
        width: 44,
        height: 44,
        alignment: Alignment.center,
        decoration: BoxDecoration(color: Tg.searchBg, shape: BoxShape.circle),
        child: Icon(icon, color: Tg.accent, size: 22),
      ),
      title: title,
      subtitle: convTitle,
      onTap: conv == null ? null : () => _open(ChatThreadScreen(conversation: conv!), remember: _q),
    );
  }

  // Bold + tint the matched substring.
  Widget _hl(String text, TextStyle base) {
    final i = _q.length < 2 ? -1 : text.toLowerCase().indexOf(_q.toLowerCase());
    if (i < 0) return Text(text, maxLines: 1, overflow: TextOverflow.ellipsis, style: base);
    return Text.rich(
      TextSpan(children: [
        TextSpan(text: text.substring(0, i)),
        TextSpan(text: text.substring(i, i + _q.length), style: base.copyWith(color: Tg.accent, fontWeight: FontWeight.w700)),
        TextSpan(text: text.substring(i + _q.length)),
      ]),
      maxLines: 1,
      overflow: TextOverflow.ellipsis,
      style: base,
    );
  }
}
