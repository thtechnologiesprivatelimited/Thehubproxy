import 'dart:async';
import 'dart:io';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:just_audio/just_audio.dart';
import 'package:path_provider/path_provider.dart';
import 'package:record/record.dart';

import '../../core/api_client.dart';
import '../billing/pricing_screen.dart';
import '../home/home_widgets.dart';
import '../../ads/ads_manager.dart';
import '../../core/models.dart';
import '../../core/session.dart';
import '../download/save_to_device.dart';
import 'album_grid.dart';
import 'chat_wallpaper.dart';
import 'chat_wallpaper_screen.dart';
import 'attach_sheet.dart';
import 'attachment_open.dart';
import 'chat_search_screen.dart';
import 'chat_upload_manager.dart';
import 'group_info_screen.dart';
import 'live_location.dart';
import 'location_picker.dart';
import 'message_context_menu.dart';
import 'pending_upload.dart';
import 'selection_bar.dart';
import 'sticker_image.dart';
import 'sticker_sheet.dart';
import 'user_profile_screen.dart';
import 'realtime.dart';
import 'linkify.dart';
import 'rich_card.dart';
import 'rich_compose.dart';
import 'tg_dates.dart';
import 'tg_floating.dart';
import 'tg_theme.dart';

class ChatThreadScreen extends ConsumerStatefulWidget {
  final Conversation conversation;
  const ChatThreadScreen({super.key, required this.conversation});

  @override
  ConsumerState<ChatThreadScreen> createState() => _ChatThreadScreenState();
}

class _ChatThreadScreenState extends ConsumerState<ChatThreadScreen> with WidgetsBindingObserver {
  final _input = TextEditingController();
  final _scroll = ScrollController();

  // Which day is at the top of the list, reported while the reader scrolls.
  final _days = TgDayTracker();
  String _floatDay = '';
  bool _dayVisible = false;
  Timer? _dayHide;
  final List<Message> _messages = [];
  final Set<String> _ids = {};
  StreamSubscription<Delivered>? _uploadSub; // app-scoped upload deliveries for this chat
  // Multi-select mode: ids of selected messages (empty ⇒ not selecting).
  final Set<String> _selected = {};
  bool get _selecting => _selected.isNotEmpty;
  StreamSubscription<Map<String, dynamic>>? _sub;
  bool _loading = true;
  bool _sending = false;
  bool _attaching = false;
  Map<String, String> _authHeaders = const {};

  // Voice messages: hold the recorder + a 1s tick while recording.
  final AudioRecorder _recorder = AudioRecorder();
  bool _recording = false;
  Duration _recElapsed = Duration.zero;
  Timer? _recTimer;
  String? _recPath;

  // Typing: whether the peer is typing (auto-cleared) + our own debounce state.
  bool _peerTyping = false;
  Timer? _peerTypingClear;
  bool _typingSent = false;
  Timer? _typingStop;

  // Presence of the 1:1 peer (groups show a member count instead).
  bool _peerOnline = false;
  DateTime? _peerLastSeen;

  /// Re-polls presence and re-renders the header while the thread is open.
  ///
  /// Two separate things go stale without this, and only one of them is about
  /// the network. The peer's state changes on the server — they close the app
  /// and "online" should become "last seen just now" — which needs the poll.
  /// But "last seen 2 minutes ago" is a sentence computed from a timestamp at
  /// build time, so it stays wrong long after the timestamp is right: sit in a
  /// thread for an hour and it still reads "2 minutes ago", because nothing
  /// asked the header to redraw. The tick fixes both, since the setState that
  /// stores the poll also recomputes the sentence.
  Timer? _presenceTick;

  /// Slow enough to be invisible on a bill (~120 requests/hour/open thread),
  /// fast enough that the minute count is never more than a minute stale — the
  /// smallest unit the header actually prints.
  static const _presencePoll = Duration(seconds: 30);

  // Delivery/read watermarks of the peer(s) for the ✓✓ ticks on our messages.
  int _peerDelivered = 0;
  int _peerRead = 0;

  // Reply / edit compose targets (mutually exclusive).
  Message? _replyTarget;
  Message? _editTarget;

  // Pinned messages (newest first); the bar shows the most recent.
  List<Message> _pins = [];

  // Whether the 1:1 peer is blocked by us (drives the header menu).
  bool _peerBlocked = false;

  String get _convId => widget.conversation.id;
  String? _peerId(String myId) => widget.conversation.other(myId)?.id;


  // Ad ~90s into a chat, re-armed every time you enter one. The 30s spacing
  // override is gone: it let a second ad land 30s after the last one, so
  // hopping between chats meant an ad every half-minute. The global gap holds.
  Timer? _dwellAd;
  void _startDwellAd() {
    _dwellAd?.cancel();
    _dwellAd = Timer(const Duration(seconds: 90), () {
      if (!mounted) return;
      // Nikhil's guard, kept: this screen stays mounted under a pushed player
      // or viewer, so `mounted` alone let the dwell ad fire over open content.
      if (ModalRoute.of(context)?.isCurrent != true) return;
      AdsManager.instance.maybeShowInterstitial(placement: 'chat_dwell');
    });
  }

  /// Names the day at the top of the viewport, and hides the label once the
  /// reader stops — it answers "where am I", which is only a question while
  /// moving. Left up permanently it would just be a second header.
  void _trackDay() {
    if (!mounted || _messages.isEmpty) return;
    final id = _days.topmostVisible([for (final m in _messages) m.id], TgFloat.headerInset(context));
    if (id == null) return;
    final at = _messages.where((m) => m.id == id);
    final day = at.isEmpty ? null : tgParseDay(at.first.createdAt);
    if (day == null) return;
    final label = tgDayLabel(day);
    // Stand down while this day's own separator is on screen — the floating
    // label exists to answer the question the separator has already answered.
    final show = !_days.isOnScreen('chip:$label', TgFloat.headerInset(context));
    if (label != _floatDay || show != _dayVisible) {
      setState(() {
        _floatDay = label;
        _dayVisible = show;
      });
    }
    if (!show) {
      _dayHide?.cancel();
      return;
    }
    _dayHide?.cancel();
    _dayHide = Timer(const Duration(milliseconds: 1100), () {
      if (mounted) setState(() => _dayVisible = false);
    });
  }

  @override
  void initState() {
    super.initState();
    _startDwellAd();
    ref.read(apiClientProvider).authHeaders().then((h) {
      if (mounted) setState(() => _authHeaders = h);
    });
    _load();
    _peerOnline = widget.conversation.peerOnline(_myId);
    // Seed the tick watermarks from the conversation's member state.
    final peer = widget.conversation.other(_myId);
    if (peer != null) {
      _peerDelivered = peer.lastDeliveredSeq;
      _peerRead = peer.lastReadSeq;
    }
    _fetchPresence();
    _startPresenceTick();
    WidgetsBinding.instance.addObserver(this);
    _fetchPins();
    _fetchBlocked();
    _sub = ref.read(realtimeProvider).events.listen(_onRealtime);
    // Uploads run in an app-scoped manager so they survive leaving the thread;
    // when one lands, append the posted message if we're still here (reload on
    // reentry dedups by id, so nothing double-shows).
    _uploadSub = ref.read(chatUploadManagerProvider.notifier).delivered.listen((e) {
      if (e.targetId == _convId && e.posted is Message) _append([e.posted as Message]);
    });
  }

  Future<void> _fetchPins() async {
    try {
      final pins = await ref.read(apiClientProvider).listPins(_convId);
      if (mounted) setState(() => _pins = pins);
    } catch (_) {/* best-effort */}
  }

  Future<void> _fetchBlocked() async {
    if (widget.conversation.isGroup) return;
    final pid = _peerId(_myId);
    if (pid == null) return;
    try {
      final blocked = await ref.read(apiClientProvider).listBlocks();
      if (mounted) setState(() => _peerBlocked = blocked.any((u) => u.id == pid));
    } catch (_) {/* best-effort */}
  }

  String get _myId => ref.read(sessionProvider).user?.id ?? '';

  void _onRealtime(Map<String, dynamic> e) {
    if (e['conversation_id'] != _convId) return;
    switch (e['type']) {
      case 'message':
        final m = Message.fromJson(e['message'] as Map<String, dynamic>);
        _append([m]);
        _markRead();
        // A message from the peer also clears their typing bubble + marks online,
        // and we acknowledge delivery so the sender sees ✓✓.
        if (m.senderId != _myId) {
          ref.read(realtimeProvider).sendDelivered(_convId, m.seq);
          if (mounted) {
            setState(() {
              _peerTyping = false;
              _peerOnline = true;
            });
          }
        }
      case 'message_edited':
        final m = Message.fromJson(e['message'] as Map<String, dynamic>);
        _replaceMessage(m);
      case 'message_deleted':
        final id = e['message_id'] as String?;
        if (id != null) {
          _markDeleted(id);
        }
      case 'receipt':
        if (e['user_id'] == _myId) return; // our own read-state, ignore
        final d = (e['delivered_seq'] as num?)?.toInt();
        final rd = (e['read_seq'] as num?)?.toInt();
        if (mounted) {
          setState(() {
            if (d != null && d > _peerDelivered) _peerDelivered = d;
            if (rd != null && rd > _peerRead) {
              _peerRead = rd;
              if (rd > _peerDelivered) _peerDelivered = rd; // read implies delivered
            }
          });
        }
      case 'reaction':
        if (e['scope'] != 'message') return;
        if (e['user_id'] == _myId) return; // already applied from our POST response
        _applyReactionDelta(e['message_id'] as String?, e['emoji'] as String?, e['on'] == true);
      case 'pin':
        _fetchPins();
      case 'typing':
        if (e['user_id'] == _myId) return; // ignore our own echo (shouldn't arrive)
        final on = e['on'] == true;
        _peerTypingClear?.cancel();
        if (mounted) setState(() => _peerTyping = on);
        if (on) {
          // Safety net: clear the indicator if no 'off' arrives.
          _peerTypingClear = Timer(const Duration(seconds: 6), () {
            if (mounted) setState(() => _peerTyping = false);
          });
        }
    }
  }

  /// Starts the header's presence tick. Groups show a fixed member count, so
  /// they get no timer at all rather than a heartbeat that can change nothing.
  void _startPresenceTick() {
    if (widget.conversation.isGroup) return;
    _presenceTick?.cancel();
    _presenceTick = Timer.periodic(_presencePoll, (_) => _fetchPresence());
  }

  /// Polling a backgrounded thread spends requests and battery on a header
  /// nobody is looking at. Stop on the way out; on the way back in, poll
  /// immediately rather than showing an hour-old "last seen" for up to another
  /// 30 seconds — returning to the app is exactly when the staleness shows.
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    super.didChangeAppLifecycleState(state);
    if (state == AppLifecycleState.resumed) {
      _fetchPresence();
      _startPresenceTick();
    } else if (state == AppLifecycleState.paused || state == AppLifecycleState.hidden) {
      _presenceTick?.cancel();
      _presenceTick = null;
    }
  }

  Future<void> _fetchPresence() async {
    if (widget.conversation.isGroup) return;
    final pid = _peerId(_myId);
    if (pid == null) return;
    try {
      final p = await ref.read(apiClientProvider).userPresence(pid);
      if (mounted) {
        setState(() {
          _peerOnline = p.online;
          _peerLastSeen = p.lastSeen;
        });
      }
    } catch (_) {
      // Presence is best-effort, but the redraw is not: the header prints a
      // duration, and dropping the setState on a failed poll would freeze the
      // minute count at whatever it read when the network went away. Losing
      // the fetch should cost the new value, not the ticking clock.
      if (mounted) setState(() {});
    }
  }

  /// Sends typing state with debouncing: on the first keystroke we emit
  /// typing:true, then schedule a typing:false 3s after the last keystroke.
  void _onInputChanged(String text) {
    final rt = ref.read(realtimeProvider);
    if (text.trim().isEmpty) {
      _stopTyping();
      return;
    }
    if (!_typingSent) {
      _typingSent = true;
      rt.sendTyping(_convId, true);
    }
    _typingStop?.cancel();
    _typingStop = Timer(const Duration(seconds: 3), _stopTyping);
  }

  void _stopTyping() {
    _typingStop?.cancel();
    if (_typingSent) {
      _typingSent = false;
      ref.read(realtimeProvider).sendTyping(_convId, false);
    }
  }

  Future<void> _load() async {
    try {
      final msgs = await ref.read(apiClientProvider).listMessages(_convId);
      _append(msgs.reversed.toList()); // API returns newest-first; show oldest→newest
    } catch (_) {/* show empty */}
    if (mounted) setState(() => _loading = false);
    _markRead();
    // Acknowledge delivery of the newest message if it's from the peer.
    if (_messages.isNotEmpty && _messages.last.senderId != _myId) {
      ref.read(realtimeProvider).sendDelivered(_convId, _messages.last.seq);
    }
    _jumpToBottom();
  }

  void _append(List<Message> incoming) {
    var changed = false;
    for (final m in incoming) {
      if (_ids.add(m.id)) {
        _messages.add(m);
        changed = true;
      }
    }
    if (changed) {
      _messages.sort((a, b) => a.seq.compareTo(b.seq));
      if (mounted) setState(() {});
      _jumpToBottom();
    }
  }

  void _replaceMessage(Message m) {
    final i = _messages.indexWhere((x) => x.id == m.id);
    if (i < 0) return;
    _messages[i] = m;
    if (mounted) setState(() {});
  }

  void _markDeleted(String id) {
    final i = _messages.indexWhere((x) => x.id == id);
    if (i < 0) return;
    _messages[i] = _messages[i].copyWith(isDeleted: true, body: '');
    if (mounted) setState(() {});
  }

  /// Applies a single peer reaction delta (the WS event carries only emoji+on).
  void _applyReactionDelta(String? messageId, String? emoji, bool on) {
    if (messageId == null || emoji == null) return;
    final i = _messages.indexWhere((x) => x.id == messageId);
    if (i < 0) return;
    final list = List<Reaction>.from(_messages[i].reactions);
    final ri = list.indexWhere((r) => r.emoji == emoji);
    if (on) {
      if (ri >= 0) {
        list[ri] = Reaction(emoji: emoji, count: list[ri].count + 1, reacted: list[ri].reacted);
      } else {
        list.add(Reaction(emoji: emoji, count: 1));
      }
    } else if (ri >= 0) {
      final c = list[ri].count - 1;
      if (c <= 0) {
        list.removeAt(ri);
      } else {
        list[ri] = Reaction(emoji: emoji, count: c, reacted: list[ri].reacted);
      }
    }
    _messages[i] = _messages[i].copyWith(reactions: list);
    if (mounted) setState(() {});
  }

  void _markRead() {
    if (_messages.isEmpty) return;
    final last = _messages.last.seq;
    ref.read(apiClientProvider).markConversationRead(_convId, last).catchError((_) {});
  }

  void _jumpToBottom() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_scroll.hasClients) {
        _scroll.animateTo(_scroll.position.maxScrollExtent, duration: const Duration(milliseconds: 200), curve: Curves.easeOut);
      }
    });
  }

  /// Picks a sticker and sends it straight away.
  ///
  /// The file is one the user already owns, so this is an ordinary send with a
  /// kind — no upload, no ownership exemption, and it advances the wallpaper
  /// like any other sent message.
  /// Emoji and stickers now share one sheet, so one button opens both.
  Future<void> _pickEmojiOrSticker() async {
    FocusScope.of(context).unfocus();
    final picked = await showEmojiStickerSheet(context);
    if (picked == null || !mounted) return;
    if (picked.emoji != null) {
      _insertEmojiIntoInput(picked.emoji!);
      return;
    }
    if (picked.gifUrl != null) {
      await _sendGif(picked.gifUrl!);
      return;
    }
    await _sendSticker(picked.fileId!);
  }

  /// Fetches a GIPHY GIF and sends it as an ordinary attachment.
  ///
  /// The bytes are stored rather than the link. A link would break the moment
  /// GIPHY moved or removed it, would not open offline, and would arrive as a
  /// URL in a conversation instead of a picture. It costs the sender quota,
  /// which is the honest price of the message actually existing.
  Future<void> _sendGif(String url) async {
    final messenger = ScaffoldMessenger.of(context);
    setState(() => _attaching = true);
    File? tmp;
    try {
      final res = await Dio().get<List<int>>(url,
          options: Options(responseType: ResponseType.bytes, receiveTimeout: const Duration(seconds: 45)));
      final bytes = res.data;
      if (bytes == null || bytes.isEmpty) throw Exception('empty');
      tmp = File('${Directory.systemTemp.path}/giphy_${DateTime.now().microsecondsSinceEpoch}.gif');
      await tmp.writeAsBytes(bytes, flush: true);
      final api = ref.read(apiClientProvider);
      final file = await api.uploadFile(file: tmp, name: 'giphy.gif');
      final msg = await api.sendMessage(_convId, fileId: file.id);
      _append([msg]);
      ref.read(wallpaperPhaseProvider.notifier).advance();
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(apiErrorMessage(e, fallback: 'Could not send that GIF'))));
    } finally {
      // The temp copy has served its purpose once the upload is done; leaving
      // it behind fills the cache directory a GIF at a time.
      if (tmp != null && await tmp.exists()) {
        await tmp.delete();
      }
      if (mounted) setState(() => _attaching = false);
    }
  }

  /// Types [emoji] at the caret, leaving the caret after it.
  void _insertEmojiIntoInput(String emoji) {
    final sel = _input.selection;
    final text = _input.text;
    final start = sel.start < 0 ? text.length : sel.start;
    final end = sel.end < 0 ? text.length : sel.end;
    _input.value = TextEditingValue(
      text: text.replaceRange(start, end, emoji),
      selection: TextSelection.collapsed(offset: start + emoji.length),
    );
    _onInputChanged(_input.text);
  }

  Future<void> _sendSticker(String fileId) async {
    if (!mounted) return;
    final messenger = ScaffoldMessenger.of(context);
    try {
      final msg = await ref.read(apiClientProvider).sendMessage(_convId, kind: 'sticker', fileId: fileId);
      _append([msg]);
      ref.read(wallpaperPhaseProvider.notifier).advance();
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(apiErrorMessage(e, fallback: 'Could not send that sticker'))));
    }
  }

  Future<void> _send() async {
    final text = _input.text.trim();
    if (text.isEmpty || _sending) return;
    setState(() => _sending = true);
    final editing = _editTarget;
    final replyTo = _replyTarget;
    _input.clear();
    _stopTyping();
    final api = ref.read(apiClientProvider);
    try {
      if (editing != null) {
        final msg = await api.editMessage(_convId, editing.id, text);
        _replaceMessage(msg);
      } else {
        final msg = await api.sendMessage(_convId, body: text, replyToId: replyTo?.id);
        _append([msg]);
        // Shift the freeform wallpaper one step, Telegram-style. Only on a
        // genuine send — an edit is not a new message and should not move the
        // background.
        ref.read(wallpaperPhaseProvider.notifier).advance();
      }
      if (mounted) {
        setState(() {
          _editTarget = null;
          _replyTarget = null;
        });
      }
    } catch (_) {
      _input.text = text; // restore on failure
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not send')));
    }
    if (mounted) setState(() => _sending = false);
  }

  // ── Message actions (driven by the long-press menu) ──────────────────────────
  void _startReply(Message m) => setState(() {
        _replyTarget = m;
        _editTarget = null;
      });

  void _startEdit(Message m) {
    setState(() {
      _editTarget = m;
      _replyTarget = null;
    });
    _input.text = m.body;
    _input.selection = TextSelection.collapsed(offset: m.body.length);
  }

  void _cancelCompose() {
    setState(() {
      _editTarget = null;
      _replyTarget = null;
    });
    _input.clear();
  }

  /// Optimistically toggles a reaction, then reconciles with the server tally.
  Future<void> _react(Message m, String emoji) async {
    try {
      final tally = await ref.read(apiClientProvider).reactMessage(_convId, m.id, emoji);
      final i = _messages.indexWhere((x) => x.id == m.id);
      if (i >= 0 && mounted) setState(() => _messages[i] = _messages[i].copyWith(reactions: tally));
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not react')));
    }
  }

  Future<void> _deleteMessage(Message m) async {
    try {
      await ref.read(apiClientProvider).deleteMessage(_convId, m.id);
      _markDeleted(m.id);
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not delete')));
    }
  }

  Future<void> _pinToggle(Message m, bool pin) async {
    final api = ref.read(apiClientProvider);
    try {
      if (pin) {
        await api.pinMessage(_convId, m.id);
      } else {
        await api.unpinMessage(_convId, m.id);
      }
      await _fetchPins();
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not update pin')));
    }
  }

  Future<void> _forward(Message m) async {
    final target = await showModalBottomSheet<Conversation>(
      context: context,
      backgroundColor: Colors.white,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(16))),
      builder: (_) => _ForwardSheet(myId: _myId),
    );
    if (target == null) return;
    try {
      final msg = await ref.read(apiClientProvider).forwardMessage(target.id, m.id);
      if (target.id == _convId) {
        _append([msg]);
      } else if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Forwarded to ${target.displayTitle(_myId)}')));
      }
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not forward')));
    }
  }

  // ── Multi-select ─────────────────────────────────────────────────────────────
  void _toggleSelect(String id) => setState(() {
        if (!_selected.remove(id)) _selected.add(id);
      });

  void _copySelected() {
    final text = _messages
        .where((m) => _selected.contains(m.id) && m.body.isNotEmpty)
        .map((m) => m.body)
        .join('\n');
    Clipboard.setData(ClipboardData(text: text));
    setState(_selected.clear);
    if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Copied')));
  }

  Future<void> _forwardSelected() async {
    // Preserve chat order when forwarding several at once.
    final ids = _messages.where((m) => _selected.contains(m.id)).map((m) => m.id).toList();
    final target = await showModalBottomSheet<Conversation>(
      context: context,
      backgroundColor: Colors.white,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(16))),
      builder: (_) => _ForwardSheet(myId: _myId),
    );
    if (target == null) return;
    try {
      for (final id in ids) {
        final msg = await ref.read(apiClientProvider).forwardMessage(target.id, id);
        if (target.id == _convId) _append([msg]);
      }
      if (mounted && target.id != _convId) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text('Forwarded ${ids.length} to ${target.displayTitle(_myId)}')));
      }
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not forward')));
    }
    if (mounted) setState(_selected.clear);
  }

  Future<void> _deleteSelected() async {
    final ids = _selected.toList();
    setState(_selected.clear);
    final api = ref.read(apiClientProvider);
    for (final id in ids) {
      try {
        await api.deleteMessage(_convId, id);
        _markDeleted(id);
      } catch (_) {/* skip ones we can't delete */}
    }
  }

  Future<void> _toggleBlock() async {
    final pid = _peerId(_myId);
    if (pid == null) return;
    final api = ref.read(apiClientProvider);
    final wasBlocked = _peerBlocked;
    try {
      if (wasBlocked) {
        await api.unblockUser(pid);
      } else {
        await api.blockUser(pid);
      }
      if (mounted) {
        setState(() => _peerBlocked = !wasBlocked);
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(wasBlocked ? 'Unblocked' : 'Blocked')));
      }
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not update block')));
    }
  }

  Future<void> _clearHistory() async {
    final ok = await _confirmChat('Clear history?', 'This removes all messages in this chat. This cannot be undone.', 'Clear');
    if (ok != true) return;
    final messenger = ScaffoldMessenger.of(context);
    try {
      await ref.read(apiClientProvider).clearConversationHistory(widget.conversation.id);
      if (mounted) setState(() => _messages.clear());
      ref.invalidate(conversationsProvider);
      messenger.showSnackBar(const SnackBar(content: Text('History cleared')));
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not clear history')));
    }
  }

  Future<void> _deleteChat() async {
    final ok = await _confirmChat('Delete chat?', 'This deletes the entire chat. This cannot be undone.', 'Delete');
    if (ok != true) return;
    final messenger = ScaffoldMessenger.of(context);
    try {
      await ref.read(apiClientProvider).deleteConversation(widget.conversation.id);
      ref.invalidate(conversationsProvider);
      if (mounted) Navigator.of(context).pop();
      messenger.showSnackBar(const SnackBar(content: Text('Chat deleted')));
    } catch (_) {
      messenger.showSnackBar(const SnackBar(content: Text('Could not delete chat')));
    }
  }

  Future<bool?> _confirmChat(String title, String body, String confirm) => showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          backgroundColor: Tg.cellBg,
          title: Text(title, style: tgText(17, color: Tg.title, weight: FontWeight.w600)),
          content: Text(body, style: tgText(14, color: Tg.subtitle, letterSpacing: 0)),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text('Cancel', style: tgText(15, color: Tg.subtitle))),
            TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text(confirm, style: tgText(15, color: Tg.destructive, weight: FontWeight.w600))),
          ],
        ),
      );

  /// Telegram-style long-press menu, anchored at the point the user pressed.
  /// Presentation lives in message_context_menu.dart; this maps the returned
  /// action key onto the existing handlers.
  Future<void> _showMessageMenu(Message m, bool mine, Offset anchor) async {
    if (m.isDeleted) return;
    final canEdit = mine && m.attachment == null && m.body.isNotEmpty;
    final isPinned = _pins.any((p) => p.id == m.id);
    final reacted = {for (final r in m.reactions) if (r.reacted) r.emoji};
    final actions = <MsgMenuAction>[
      const MsgMenuAction('reply', Icons.reply_rounded, 'Reply'),
      if (m.body.isNotEmpty) const MsgMenuAction('copy', Icons.copy_rounded, 'Copy'),
      const MsgMenuAction('forward', Icons.forward_rounded, 'Forward'),
      MsgMenuAction(isPinned ? 'unpin' : 'pin', isPinned ? Icons.push_pin_outlined : Icons.push_pin_rounded,
          isPinned ? 'Unpin' : 'Pin'),
      if (canEdit) const MsgMenuAction('edit', Icons.edit_rounded, 'Edit'),
      const MsgMenuAction('select', Icons.check_circle_outline_rounded, 'Select'),
      if (mine) const MsgMenuAction('delete', Icons.delete_outline_rounded, 'Delete'),
    ];
    final res = await showMessageContextMenu(context, anchor: anchor, mine: mine, actions: actions, reacted: reacted);
    if (!mounted || res == null) return;
    if (res.startsWith('react:')) {
      _react(m, res.substring(6));
      return;
    }
    switch (res) {
      case 'more':
        await _pickMoreReaction(m);
      case 'reply':
        _startReply(m);
      case 'copy':
        _copyText(m);
      case 'forward':
        await _forward(m);
      case 'pin':
        await _pinToggle(m, true);
      case 'unpin':
        await _pinToggle(m, false);
      case 'edit':
        _startEdit(m);
      case 'select':
        setState(() => _selected.add(m.id));
      case 'delete':
        await _deleteMessage(m);
    }
  }

  /// Full emoji grid behind the pill's "more" chevron.
  Future<void> _pickMoreReaction(Message m) async {
    const more = ['👍', '👎', '❤️', '🔥', '🥰', '👏', '😄', '😮', '😢', '🙏', '🎉', '💯', '😍', '🤔', '🙌', '🤯'];
    final emoji = await showModalBottomSheet<String>(
      context: context,
      backgroundColor: Colors.white,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(16))),
      builder: (ctx) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Wrap(
            spacing: 10,
            runSpacing: 10,
            alignment: WrapAlignment.center,
            children: more
                .map((e) => GestureDetector(
                      onTap: () => Navigator.pop(ctx, e),
                      child: Text(e, style: const TextStyle(fontSize: 30)),
                    ))
                .toList(),
          ),
        ),
      ),
    );
    if (emoji != null) await _react(m, emoji);
  }

  void _copyText(Message m) {
    Clipboard.setData(ClipboardData(text: m.body));
    if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Copied')));
  }

  /// Telegram-style tabbed attach sheet. DMs have no rich post types, so
  /// Telegram-style tabbed attach sheet with the full option set (gallery album +
  /// Location/Poll/Contact).
  Future<void> _attach() async {
    if (_attaching || _sending) return;
    final res = await showAttachSheet(context);
    if (res == null || !mounted) return;
    switch (res.action) {
      case AttachAction.album:
        await _sendAlbum(res.files, res.caption, res.asFile);
      case AttachAction.location:
        await _shareLocation();
      case AttachAction.poll:
        await _createPoll();
      case AttachAction.contact:
        await _shareContact();
    }
  }

  /// Shows the album optimistically in the chat with per-file progress, then
  /// uploads + sends (Telegram-style). Cancel ✕ aborts; failure shows Retry.
  Future<void> _sendAlbum(List<File> files, [String caption = '', bool asFile = false]) async {
    if (files.isEmpty) return;
    final replyTo = _replyTarget;
    setState(() => _replyTarget = null);
    // Hand off to the app-scoped manager: the upload + send now outlive this
    // screen (navigating away no longer cancels it) and are persisted so they
    // resume after an app kill. `as_file` marks a File-tab send so videos render
    // as document cards, not inline players.
    ref.read(chatUploadManagerProvider.notifier).enqueue(
          targetId: _convId,
          isChannel: false,
          files: files,
          caption: caption,
          replyToId: replyTo?.id,
          asFile: asFile,
        );
  }

  /// Sends a rich message (location/poll/contact) whose payload rides in `meta`.
  Future<void> _postRich(String kind, Map<String, dynamic> meta) async {
    if (_attaching || _sending) return;
    setState(() => _attaching = true);
    try {
      final msg = await ref.read(apiClientProvider).sendMessage(_convId, kind: kind, meta: meta);
      _append([msg]);
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not send')));
    }
    if (mounted) setState(() => _attaching = false);
  }

  /// Telegram-style location sheet: pick a spot on the map, a nearby venue, or
  /// start a live share (which keeps streaming fixes via LiveLocationService).
  Future<void> _shareLocation() async {
    final pick = await showLocationPicker(context);
    if (pick == null || !mounted) return;
    if (pick.kind == 'live') {
      final until = DateTime.now().add(Duration(minutes: pick.liveMinutes));
      setState(() => _attaching = true);
      try {
        final msg = await ref.read(apiClientProvider).sendMessage(_convId, kind: 'live_location', meta: {
          'lat': pick.lat,
          'lng': pick.lng,
          'live_until': until.toUtc().toIso8601String(),
        });
        _append([msg]);
        ref.read(liveLocationProvider.notifier).start(convId: _convId, messageId: msg.id, until: until);
      } catch (_) {
        if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not send')));
      }
      if (mounted) setState(() => _attaching = false);
      return;
    }
    await _postRich('location', {
      'lat': pick.lat,
      'lng': pick.lng,
      if (pick.address != null) 'address': pick.address,
      if (pick.title != null) 'title': pick.title,
    });
  }

  Future<void> _createPoll() async {
    final poll = await showModalBottomSheet<Map<String, dynamic>>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.white,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(16))),
      builder: (_) => const PollComposer(),
    );
    if (poll != null) await _postRich('poll', poll);
  }

  Future<void> _shareContact() async {
    final contact = await showDialog<Map<String, dynamic>>(
      context: context,
      builder: (_) => const ContactDialog(),
    );
    if (contact != null) await _postRich('contact', contact);
  }

  Future<void> _voteMessagePoll(Message m, int option) async {
    try {
      final poll = await ref.read(apiClientProvider).voteMessagePoll(_convId, m.id, option);
      final i = _messages.indexWhere((x) => x.id == m.id);
      if (i >= 0 && mounted) setState(() => _messages[i] = _messages[i].copyWith(poll: poll));
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not vote')));
    }
  }

  // ── Voice messages ─────────────────────────────────────────────────────────

  /// Begin recording a voice message (after a mic-permission check). The composer
  /// swaps to a recording bar; [_stopAndSendRecording] or [_cancelRecording] ends it.
  Future<void> _startRecording() async {
    if (_recording || _sending || _attaching) return;
    if (!await _recorder.hasPermission()) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Microphone access is needed for voice messages')));
      return;
    }
    final dir = await getTemporaryDirectory();
    final path = '${dir.path}/voice-${DateTime.now().millisecondsSinceEpoch}.m4a';
    try {
      await _recorder.start(const RecordConfig(encoder: AudioEncoder.aacLc), path: path);
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not start recording')));
      return;
    }
    _recPath = path;
    setState(() {
      _recording = true;
      _recElapsed = Duration.zero;
    });
    _recTimer = Timer.periodic(const Duration(seconds: 1), (_) {
      if (mounted) setState(() => _recElapsed += const Duration(seconds: 1));
    });
  }

  /// Discard the in-progress recording without sending.
  Future<void> _cancelRecording() async {
    _recTimer?.cancel();
    try {
      await _recorder.stop();
    } catch (_) {/* ignore */}
    final p = _recPath;
    if (p != null) {
      try {
        await File(p).delete();
      } catch (_) {/* ignore */}
    }
    _recPath = null;
    if (mounted) setState(() => _recording = false);
  }

  /// Stop recording, then upload + send it as an audio attachment (same pipeline
  /// as [_attach] — the server classifies .m4a as kind=audio automatically).
  Future<void> _stopAndSendRecording() async {
    _recTimer?.cancel();
    String? path;
    try {
      path = await _recorder.stop();
    } catch (_) {/* ignore */}
    path ??= _recPath;
    final tooShort = _recElapsed < const Duration(seconds: 1);
    setState(() => _recording = false);
    if (path == null || tooShort) {
      if (path != null) {
        try {
          await File(path).delete();
        } catch (_) {/* ignore */}
      }
      return;
    }
    setState(() => _attaching = true);
    final api = ref.read(apiClientProvider);
    try {
      final file = await api.uploadFile(file: File(path), name: 'Voice ${DateTime.now().millisecondsSinceEpoch}.m4a');
      final msg = await api.sendMessage(_convId, fileId: file.id);
      _append([msg]);
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not send voice message')));
    }
    try {
      await File(path).delete();
    } catch (_) {/* ignore */}
    _recPath = null;
    if (mounted) setState(() => _attaching = false);
  }


  /// Every [_promoEvery] messages, surface the Premium banner inline (free users
  /// only) — the same card the Home tab shows, so upgrade is discoverable from
  /// inside long conversations.
  static const _promoEvery = 35;
  Widget _promo(int i, Widget child) {
    final premium = ref.read(sessionProvider).user?.isPremium ?? false;
    if (premium || i == 0 || i % _promoEvery != 0) return child;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(8, 6, 8, 10),
          child: PremiumBanner(
            onTap: () => Navigator.of(context).push(
              MaterialPageRoute(builder: (_) => const PricingScreen(source: 'chat_inline_banner')),
            ),
          ),
        ),
        child,
      ],
    );
  }

  @override
  void dispose() {
    _dwellAd?.cancel();
    _stopTyping();
    _presenceTick?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    _peerTypingClear?.cancel();
    _typingStop?.cancel();
    _recTimer?.cancel();
    _recorder.dispose();
    _sub?.cancel();
    _uploadSub?.cancel();
    _input.dispose();
    _dayHide?.cancel();
    _scroll.dispose();
    super.dispose();
  }

  String _subtitle(String myId) {
    if (_peerTyping) return 'typing…';
    if (widget.conversation.isGroup) {
      final n = widget.conversation.members.length;
      return '$n member${n == 1 ? '' : 's'}';
    }
    final presence = _peerOnline
        ? 'online'
        : (_peerLastSeen != null ? 'last seen ${_friendlyTime(_peerLastSeen!)}' : 'last seen recently');
    // The peer's @handle rides along with presence: it is often the only stable
    // way to tell two people apart now that names are freely chosen.
    final handle = widget.conversation.other(myId)?.handle;
    return handle == null ? presence : '$handle · $presence';
  }

  String _friendlyTime(DateTime t) {
    final d = DateTime.now().difference(t);
    if (d.inMinutes < 1) return 'just now';
    if (d.inMinutes < 60) return '${d.inMinutes}m ago';
    if (d.inHours < 24) return '${d.inHours}h ago';
    if (d.inDays < 7) return '${d.inDays}d ago';
    return '${t.day}/${t.month}/${t.year}';
  }

  /// Tick state for one of our outgoing messages, from the peer watermarks.
  _Tick _tickFor(Message m) {
    if (_peerRead >= m.seq) return _Tick.seen;
    if (_peerDelivered >= m.seq) return _Tick.delivered;
    return _Tick.sent;
  }

  @override
  Widget build(BuildContext context) {
    final myId = ref.watch(sessionProvider).user?.id ?? '';
    final title = widget.conversation.displayTitle(myId);
    final sub = _subtitle(myId);
    final online = _peerOnline || _peerTyping;
    final api = ref.read(apiClientProvider);
    // Optimistic upload cards for this chat, owned by the app-scoped manager.
    final uploads = ref.watch(chatUploadManagerProvider).where((j) => j.targetId == _convId).toList();
    return Scaffold(
      backgroundColor: Tg.wallpaperTop,
      appBar: _selecting
          ? SelectionAppBar(
              count: _selected.length,
              onClose: () => setState(_selected.clear),
              actions: [
                selectionAction(Icons.copy_rounded, 'Copy', _copySelected),
                selectionAction(Icons.forward_rounded, 'Forward', _forwardSelected),
                selectionAction(Icons.delete_outline_rounded, 'Delete', _deleteSelected, color: Tg.destructive),
              ],
            )
          : _TgChatHeader(
        title: title,
        subtitle: sub,
        subtitleHighlight: online,
        // Group → its photo; DM → the peer's avatar (full URL or null).
        imageUrl: widget.conversation.isGroup
            ? (widget.conversation.hasAvatar ? api.groupAvatarUrl(widget.conversation.id) : null)
            : widget.conversation.other(myId)?.avatarUrl,
        onTitleTap: widget.conversation.isGroup
            ? () => Navigator.of(context).push(
                  MaterialPageRoute(builder: (_) => GroupInfoScreen(conversation: widget.conversation)),
                )
            : () {
                final peer = widget.conversation.other(myId);
                if (peer == null) return;
                Navigator.of(context).push(
                  MaterialPageRoute(builder: (_) => UserProfileScreen(userId: peer.id, conversation: widget.conversation)),
                );
              },
        actions: [
          TgHeaderAction(
            icon: Icons.search_rounded,
            tooltip: 'Search',
            onTap: () => Navigator.of(context).push(
              MaterialPageRoute(builder: (_) => ChatSearchScreen(conversationId: widget.conversation.id)),
            ),
          ),
          if (widget.conversation.isGroup)
            TgHeaderAction(
              icon: Icons.group_rounded,
              tooltip: 'Group info',
              onTap: () => Navigator.of(context).push(
                MaterialPageRoute(builder: (_) => GroupInfoScreen(conversation: widget.conversation)),
              ),
            )
          else
            SizedBox(
              width: 42,
              height: TgFloat.bar,
              child: PopupMenuButton<String>(
                padding: EdgeInsets.zero,
                icon: Icon(Icons.more_vert_rounded, color: Tg.title, size: 22),
                onSelected: (v) {
                  switch (v) {
                    case 'block':
                      _toggleBlock();
                    case 'clear':
                      _clearHistory();
                    case 'delete':
                      _deleteChat();
                    case 'wallpaper':
                      Navigator.of(context).push(MaterialPageRoute(
                        builder: (_) => ChatWallpaperScreen(
                          conversationId: _convId,
                          chatTitle: widget.conversation.displayTitle(myId),
                        ),
                      ));
                  }
                },
                itemBuilder: (_) => [
                  if (!widget.conversation.isSaved)
                    PopupMenuItem(value: 'block', child: Text(_peerBlocked ? 'Unblock user' : 'Block user')),
                  const PopupMenuItem(value: 'wallpaper', child: Text('Chat wallpaper')),
                  const PopupMenuItem(value: 'clear', child: Text('Clear history')),
                  const PopupMenuItem(value: 'delete', child: Text('Delete chat')),
                ],
              ),
            ),
        ],
      ),
      // The wallpaper runs the full height of the screen and the header floats
      // on top of it, rather than the header cutting it off at a hard line.
      extendBodyBehindAppBar: true,
      body: PopScope(
        canPop: !_selecting,
        onPopInvokedWithResult: (didPop, _) {
          if (!didPop && _selecting) setState(_selected.clear);
        },
        child: TgWallpaper(
          conversationId: _convId,
        child: Padding(
          padding: EdgeInsets.only(top: TgFloat.headerInset(context)),
          child: Column(
          children: [
            if (_pins.isNotEmpty) _PinnedBar(message: _pins.first, onTap: _scrollToMessage),
            Expanded(
              child: Stack(
                children: [
              _loading
                  ? const Center(child: CircularProgressIndicator(strokeWidth: 2.4, color: Colors.white))
                  : (_messages.isEmpty && uploads.isEmpty)
                      ? Center(child: _emptyHint())
                      : NotificationListener<ScrollNotification>(
                          onNotification: (n) {
                            if (n is ScrollUpdateNotification) _trackDay();
                            return false;
                          },
                          child: ListView.builder(
                          controller: _scroll,
                          padding: const EdgeInsets.fromLTRB(8, 10, 8, 8),
                          itemCount: _messages.length + uploads.length,
                          itemBuilder: (_, i) {
                            if (i >= _messages.length) {
                              final job = uploads[i - _messages.length];
                              return PendingAlbumCard(
                                upload: job.pending,
                                asFile: job.asFile,
                                onCancel: () => ref.read(chatUploadManagerProvider.notifier).cancel(job.id),
                                onCancelFile: (i) => ref.read(chatUploadManagerProvider.notifier).cancelFile(job.id, i),
                                onRetry: () => ref.read(chatUploadManagerProvider.notifier).retry(job.id),
                              );
                            }
                            final m = _messages[i];
                            final mine = m.senderId == myId;
                            final prev = i > 0 ? _messages[i - 1] : null;
                            // Telegram groups consecutive messages from the same
                            // sender; only the last of a run carries the tail.
                            final next = i < _messages.length - 1 ? _messages[i + 1] : null;
                            final tail = next == null || next.senderId != m.senderId;
                            final firstOfRun = prev == null || prev.senderId != m.senderId;
                            // A day separator whenever the calendar day turns
                            // over, so a conversation resumed a week later does
                            // not read as one unbroken sitting.
                            final day = tgParseDay(m.createdAt);
                            final prevDay = tgParseDay(prev?.createdAt);
                            final newDay = day != null && (prevDay == null || !tgSameDay(prevDay, day));
                            return Column(
                              key: _days.keyFor(m.id),
                              crossAxisAlignment: CrossAxisAlignment.stretch,
                              children: [
                                if (newDay)
                                  Padding(
                                    key: _days.keyFor('chip:${tgDayLabel(day)}'),
                                    padding: const EdgeInsets.symmetric(vertical: 8),
                                    child: TgDateChip(label: tgDayLabel(day)),
                                  ),
                                _promo(i, _Bubble(
                              message: m,
                              mine: mine,
                              tail: tail,
                              firstOfRun: firstOfRun,
                              isGroup: widget.conversation.isGroup,
                              senderName: mine ? '' : _nameFor(m.senderId),
                              convId: _convId,
                              headers: _authHeaders,
                              api: api,
                              tick: mine ? _tickFor(m) : _Tick.none,
                              onMenu: (pos) => _showMessageMenu(m, mine, pos),
                              onReact: (emoji) => _react(m, emoji),
                              onVote: (option) => _voteMessagePoll(m, option),
                              selecting: _selecting,
                              selected: _selected.contains(m.id),
                              onToggleSelect: () => _toggleSelect(m.id),
                              liveActive: ref.watch(liveLocationProvider).contains(m.id),
                              onStopLive: () => ref.read(liveLocationProvider.notifier).stop(m.id),
                            )),
                              ],
                            );
                          },
                        ),
                        ),
                  // The day label rides the top edge while the reader moves,
                  // then gets out of the way. Ignores pointers so it never
                  // eats a tap meant for the message underneath it.
                  Positioned(
                    top: 6,
                    left: 0,
                    right: 0,
                    child: IgnorePointer(
                      child: AnimatedOpacity(
                        opacity: _dayVisible && _floatDay.isNotEmpty ? 1 : 0,
                        duration: const Duration(milliseconds: 180),
                        child: TgDateChip(label: _floatDay, floating: true),
                      ),
                    ),
                  ),
                ],
              ),
            ),
            if (_replyTarget != null || _editTarget != null)
              _ComposePreview(
                editing: _editTarget != null,
                message: _editTarget ?? _replyTarget!,
                onCancel: _cancelCompose,
              ),
            _Composer(
              controller: _input,
              sending: _sending,
              attaching: _attaching,
              onSend: _send,
              onAttach: _attach,
              onChanged: _onInputChanged,
              recording: _recording,
              recElapsed: _recElapsed,
              onMicTap: _startRecording,
              onStickerTap: _pickEmojiOrSticker,
              onCancelRec: _cancelRecording,
              onSendRec: _stopAndSendRecording,
            ),
          ],
        ),
        ),
      ),
      ),
    );
  }

  void _scrollToMessage(String id) {
    final i = _messages.indexWhere((m) => m.id == id);
    if (i < 0 || !_scroll.hasClients) return;
    // Approximate jump; exact offset needs item extents, good enough to surface it.
    final frac = _messages.isEmpty ? 0.0 : i / _messages.length;
    _scroll.animateTo(_scroll.position.maxScrollExtent * frac,
        duration: const Duration(milliseconds: 250), curve: Curves.easeOut);
  }

  String _nameFor(String? senderId) {
    if (senderId == null) return '';
    final m = widget.conversation.members.where((e) => e.id == senderId);
    return m.isEmpty ? '' : m.first.name;
  }

  Widget _emptyHint() => Container(
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
        decoration: BoxDecoration(color: const Color(0x33000000), borderRadius: BorderRadius.circular(14)),
        child: Text('No messages here yet…', style: tgText(13, color: Colors.white, weight: FontWeight.w500)),
      );
}

/// Telegram chat nav bar: "‹ Chats" back, centered name + presence, avatar.
class _TgChatHeader extends StatelessWidget implements PreferredSizeWidget {
  final String title;
  final String subtitle;
  final bool subtitleHighlight;
  final List<Widget> actions;
  final VoidCallback? onTitleTap;
  final String? imageUrl;
  const _TgChatHeader({required this.title, required this.subtitle, required this.subtitleHighlight, this.actions = const [], this.onTitleTap, this.imageUrl});

  // The peer's / group's photo when available, else the identity-tinted initial.
  Widget _avatar() {
    final fallback = TgAvatar(label: title, size: 38);
    if (imageUrl == null || imageUrl!.isEmpty) return fallback;
    return ClipOval(
      child: CachedNetworkImage(
        imageUrl: imageUrl!,
        width: 38,
        height: 38,
        fit: BoxFit.cover,
        placeholder: (_, _) => fallback,
        errorWidget: (_, _, _) => fallback,
      ),
    );
  }

  @override
  Size get preferredSize => const Size.fromHeight(TgFloat.headerHeight);

  @override
  Widget build(BuildContext context) => TgFloatingHeader(
        avatar: _avatar(),
        title: title,
        subtitle: subtitle,
        subtitleHighlight: subtitleHighlight,
        onTitleTap: onTitleTap,
        actions: actions,
      );
}

/// Tri-state delivery indicator for our outgoing messages.
enum _Tick { none, sent, delivered, seen }

class _Bubble extends StatelessWidget {
  final Message message;
  final bool mine;
  final bool tail;
  final bool firstOfRun;
  final bool isGroup;
  final String senderName;
  final String convId;
  final Map<String, String> headers;
  final ApiClient api;
  final _Tick tick;
  final ValueChanged<Offset> onMenu;
  final ValueChanged<String> onReact;
  final ValueChanged<int> onVote;
  final bool selecting;
  final bool selected;
  final VoidCallback onToggleSelect;
  final bool liveActive; // I'm streaming live location to this message
  final VoidCallback? onStopLive;
  const _Bubble({
    required this.message,
    required this.mine,
    required this.tail,
    required this.firstOfRun,
    required this.isGroup,
    required this.senderName,
    required this.convId,
    required this.headers,
    required this.api,
    required this.tick,
    required this.onMenu,
    required this.onReact,
    required this.onVote,
    required this.selecting,
    required this.selected,
    required this.onToggleSelect,
    this.liveActive = false,
    this.onStopLive,
  });

  String _time() {
    final iso = message.createdAt;
    if (iso == null) return '';
    final t = DateTime.tryParse(iso)?.toLocal();
    if (t == null) return '';
    final h = t.hour.toString().padLeft(2, '0');
    final m = t.minute.toString().padLeft(2, '0');
    return '$h:$m';
  }

  @override
  Widget build(BuildContext context) {
    final maxW = MediaQuery.of(context).size.width * 0.76;
    final pad = EdgeInsets.only(top: firstOfRun ? 10 : 2.5, bottom: tail ? 2.5 : 0);

    if (message.isDeleted) {
      return Padding(
        padding: pad,
        child: Align(
          alignment: mine ? Alignment.centerRight : Alignment.centerLeft,
          child: TgBubble(
            mine: mine,
            maxWidth: maxW,
            child: Row(mainAxisSize: MainAxisSize.min, children: [
              Icon(Icons.block_rounded, size: 15, color: Tg.subtitle),
              const SizedBox(width: 6),
              Text('This message was deleted', style: tgText(15, color: Tg.subtitle).copyWith(fontStyle: FontStyle.italic)),
            ]),
          ),
        ),
      );
    }

    final att = message.firstAttachment;
    final asFile = message.meta?['as_file'] == true; // video sent "as file" → doc card
    // Stickers are an image message with a kind, so they must be checked BEFORE
    // the generic image branch or they render as an ordinary photo in a bubble.
    final isSticker = message.kind == 'sticker';
    final showName = isGroup && !mine && firstOfRun && senderName.isNotEmpty;
    // A photo or video with NOTHING else to show — no caption, no reply quote,
    // no forward label, no sender name — needs no bubble. The media already has
    // its own rounded corners and carries the timestamp on a scrim, so the
    // bubble only adds a coloured frame that fights whatever wallpaper is
    // behind it. Anything with text still needs the bubble to hold it.
    final isBareMedia = att != null &&
        !asFile &&
        !isSticker &&
        (att.isImage || att.isVideo) &&
        message.body.isEmpty &&
        message.replyTo == null &&
        !message.isForwarded &&
        !showName;
    final meta = _MetaLine(time: _time(), mine: mine, tick: tick, edited: message.isEdited);

    final isRich = message.kind == 'location' || message.kind == 'live_location' || message.kind == 'poll' || message.kind == 'contact';

    Widget content;
    if (isRich) {
      // Location / poll / contact — rendered by the shared RichCard, with the
      // time on its own line beneath (these carry no free-text body).
      content = Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (showName)
            Padding(
              padding: const EdgeInsets.only(bottom: 2),
              child: Text(senderName, style: tgText(13.5, color: Tg.avatarGradient(senderName).last, weight: FontWeight.w600)),
            ),
          if (message.replyTo != null) _replyQuote(message.replyTo!),
          RichCard(
            kind: message.kind,
            meta: message.meta,
            poll: message.poll,
            onVote: onVote,
            messageId: message.id,
            liveActive: liveActive,
            onStopLive: onStopLive,
          ),
          Padding(padding: const EdgeInsets.only(top: 6, left: 4, bottom: 2), child: meta),
        ],
      );
    } else if (message.isAlbum) {
      // Telegram-style album: a mosaic, then body + time beneath it.
      content = Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (showName)
            Padding(
              padding: const EdgeInsets.only(bottom: 2),
              child: Text(senderName, style: tgText(13.5, color: Tg.avatarGradient(senderName).last, weight: FontWeight.w600)),
            ),
          if (message.isForwarded) _forwardedLabel(),
          if (message.replyTo != null) _replyQuote(message.replyTo!),
          AlbumGrid(
            attachments: message.attachments,
            urlFor: (fid) => api.conversationFileUrl(convId, fid),
            posterFor: (fid) => api.conversationPosterUrl(convId, fid),
            api: api,
            headers: headers,
            maxWidth: maxW - 12,
            fileChipBuilder: _fileChip,
            asFile: asFile,
            mine: mine,
          ),
          const SizedBox(height: 4),
          Text.rich(
            TextSpan(children: [
              if (message.body.isNotEmpty) ...linkifySpans(message.body, tgText(16, color: Tg.bubbleText, height: 1.3)),
              WidgetSpan(
                alignment: PlaceholderAlignment.bottom,
                child: Padding(padding: const EdgeInsets.only(left: 8), child: meta),
              ),
            ]),
          ),
        ],
      );
    } else if (isSticker && att != null) {
      // Fixed box rather than the bubble's max width, so a sticker is the same
      // size whoever sent it and whatever its source image happened to be.
      content = Column(crossAxisAlignment: mine ? CrossAxisAlignment.end : CrossAxisAlignment.start, children: [
        SizedBox(
          width: 132,
          height: 132,
          // A sent sticker may be Lottie. It plays once and stops: a sticker
          // looping forever in a scrollback turns the whole conversation into
          // something that will not sit still.
          child: StickerImage(
            sticker: StickerItem(id: att.id, fileId: att.id, name: att.name),
            url: api.conversationFileUrl(convId, att.id),
            headers: headers,
            width: 132,
            height: 132,
            loop: false,
          ),
        ),
        // The timestamp sits outside, since there is no bubble to hold it.
        Padding(padding: const EdgeInsets.only(top: 2), child: meta),
      ]);
    } else if (att != null && att.isImage) {
      // Image fills the bubble; meta floats bottom-right on a scrim.
      content = _imageBubble(context, att, maxW, meta);
    } else if (att != null && att.isVideo && asFile) {
      // Video sent "as a file": Telegram-style document card with a poster
      // thumbnail + filename + size (not an inline player).
      content = Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (showName)
            Padding(
              padding: const EdgeInsets.only(bottom: 2),
              child: Text(senderName, style: tgText(13.5, color: Tg.avatarGradient(senderName).last, weight: FontWeight.w600)),
            ),
          if (message.isForwarded) _forwardedLabel(),
          if (message.replyTo != null) _replyQuote(message.replyTo!),
          videoFileCard(
            att: att,
            posterUrl: api.conversationPosterUrl(convId, att.id),
            api: api,
            mine: mine,
            onTap: () => openAttachment(context, url: api.conversationFileUrl(convId, att.id), headers: headers, att: att, api: api),
            onDownload: mine ? null : () => saveAttachmentToDevice(context, fileId: att.id, url: api.conversationFileUrl(convId, att.id), name: att.name, sizeBytes: att.sizeBytes, kind: att.kind),
          ),
          Text.rich(TextSpan(children: [
            if (message.body.isNotEmpty) ...linkifySpans(message.body, tgText(16, color: Tg.bubbleText, height: 1.3)),
            WidgetSpan(alignment: PlaceholderAlignment.bottom, child: Padding(padding: const EdgeInsets.only(left: 8), child: meta)),
          ])),
        ],
      );
    } else if (att != null && att.isVideo) {
      // Video: poster thumbnail + play badge, opens the in-app player on tap.
      content = _videoBubble(context, att, maxW, meta);
    } else {
      content = Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (showName)
            Padding(
              padding: const EdgeInsets.only(bottom: 2),
              child: Text(senderName, style: tgText(13.5, color: Tg.avatarGradient(senderName).last, weight: FontWeight.w600)),
            ),
          if (message.isForwarded) _forwardedLabel(),
          if (message.replyTo != null) _replyQuote(message.replyTo!),
          if (att != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 4),
              child: att.isAudio
                  ? _VoiceBubble(url: api.fileContentUrl(att.id), headers: headers, mine: mine)
                  : GestureDetector(
                      onTap: () => openAttachment(context, url: api.conversationFileUrl(convId, att.id), headers: headers, att: att, api: api),
                      child: _fileChip(att),
                    ),
            ),
          // Body text with the time flowing inline at the end (Telegram-style).
          Text.rich(
            TextSpan(children: [
              if (message.body.isNotEmpty) ...linkifySpans(message.body, tgText(16, color: Tg.bubbleText, height: 1.3)),
              if (message.body.isEmpty && att != null) const TextSpan(text: ''),
              WidgetSpan(
                alignment: PlaceholderAlignment.bottom,
                child: Padding(padding: const EdgeInsets.only(left: 8), child: meta),
              ),
            ]),
          ),
        ],
      );
    }

    final row = Align(
      alignment: mine ? Alignment.centerRight : Alignment.centerLeft,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onLongPressStart: selecting ? null : (d) => onMenu(d.globalPosition),
        child: Column(
          crossAxisAlignment: mine ? CrossAxisAlignment.end : CrossAxisAlignment.start,
          children: [
            // A sticker wears no bubble: the artwork is the message, and a
            // tinted rounded rectangle around a transparent PNG is exactly the
            // thing stickers exist to avoid.
            if (isSticker || isBareMedia)
              content
            else
              TgBubble(mine: mine, maxWidth: maxW, child: content),
            if (message.reactions.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 3),
                child: _ReactionChips(reactions: message.reactions, onTap: onReact),
              ),
          ],
        ),
      ),
    );

    if (!selecting) return Padding(padding: pad, child: row);

    // Selection mode: the whole row toggles, with a leading check + tint.
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onToggleSelect,
      child: Container(
        color: selected ? Tg.accent.withValues(alpha: 0.10) : null,
        padding: pad,
        child: Row(
          children: [
            Padding(
              padding: const EdgeInsets.only(left: 8, right: 2),
              child: Icon(
                selected ? Icons.check_circle_rounded : Icons.radio_button_unchecked_rounded,
                color: selected ? Tg.accent : Tg.muteGray,
                size: 22,
              ),
            ),
            Expanded(child: IgnorePointer(child: row)),
          ],
        ),
      ),
    );
  }

  Widget _forwardedLabel() => Padding(
        padding: const EdgeInsets.only(bottom: 2),
        child: Text('Forwarded', style: tgText(12.5, color: Tg.accent, weight: FontWeight.w600).copyWith(fontStyle: FontStyle.italic)),
      );

  Widget _replyQuote(ReplyPreview rp) {
    final text = rp.isDeleted ? 'Deleted message' : (rp.body.isEmpty ? 'Attachment' : rp.body);
    return Container(
      margin: const EdgeInsets.only(bottom: 4),
      padding: const EdgeInsets.fromLTRB(8, 3, 8, 3),
      decoration: BoxDecoration(
        border: Border(left: BorderSide(color: Tg.accent, width: 3)),
        color: const Color(0x14007AFF),
        borderRadius: BorderRadius.circular(4),
      ),
      child: Text(text, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(14, color: Tg.subtitle)),
    );
  }

  Widget _imageBubble(BuildContext context, Attachment att, double maxW, Widget meta) {
    final url = api.conversationFileUrl(convId, att.id);
    return GestureDetector(
      onTap: () => Navigator.of(context).push(MaterialPageRoute(
        builder: (_) => _AttachmentImage(url: url, headers: headers, name: att.name),
      )),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(12),
        child: Stack(
          children: [
            CachedNetworkImage(
              imageUrl: url,
              httpHeaders: headers,
              width: maxW - 12,
              fit: BoxFit.cover,
              placeholder: (_, _) => Container(height: 160, width: maxW - 12, color: Colors.black12, child: const Center(child: CircularProgressIndicator(strokeWidth: 2))),
              errorWidget: (_, _, _) => _fileChip(att),
            ),
            Positioned(
              right: 6,
              bottom: 5,
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                decoration: BoxDecoration(color: const Color(0x55000000), borderRadius: BorderRadius.circular(10)),
                child: _MetaLine(time: _time(), mine: mine, onImage: true, tick: tick, edited: message.isEdited),
              ),
            ),
          ],
        ),
      ),
    );
  }

  // Video bubble: the transcode-worker poster with a centred play badge (falls
  // back to a dark tile until the poster is ready). Tap opens the in-app player.
  Widget _videoBubble(BuildContext context, Attachment att, double maxW, Widget meta) {
    final poster = api.conversationPosterUrl(convId, att.id);
    return GestureDetector(
      onTap: () => openAttachment(context, url: api.conversationFileUrl(convId, att.id), headers: headers, att: att, api: api),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(12),
        child: Stack(
          alignment: Alignment.center,
          children: [
            VideoPoster(
              url: poster,
              api: api,
              width: maxW - 12,
              height: (maxW - 12) * 0.62,
              fallback: videoPosterFallback(width: maxW - 12, height: (maxW - 12) * 0.62, iconSize: 40),
            ),
            videoPlayBadge(),
            // Title + duration, top-left: the bottom-right corner is the meta
            // line's, and a video's own name is otherwise invisible in chat.
            Positioned(
              left: 6,
              top: 5,
              right: 6,
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                videoDurationBadge(att.durationLabel),
                if (att.durationLabel != null && att.name.isNotEmpty) const SizedBox(width: 5),
                if (att.name.isNotEmpty)
                  Flexible(
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1.5),
                      decoration: BoxDecoration(color: const Color(0x99000000), borderRadius: BorderRadius.circular(4)),
                      child: Text(att.name,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(color: Colors.white, fontSize: 11, fontWeight: FontWeight.w500, height: 1.25)),
                    ),
                  ),
              ]),
            ),
            Positioned(
              right: 6,
              bottom: 5,
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                decoration: BoxDecoration(color: const Color(0x55000000), borderRadius: BorderRadius.circular(10)),
                child: _MetaLine(time: _time(), mine: mine, onImage: true, tick: tick, edited: message.isEdited),
              ),
            ),
          ],
        ),
      ),
    );
  }

  // Telegram-style file card: a rounded thumbnail with a download glyph, the
  // filename as the title, and "size · EXT" beneath.
  Widget _fileChip(Attachment att) {
    final grad = mine ? const [Color(0xFF6FBF73), Color(0xFF4CAF50)] : Tg.avatarGradient(att.name);
    final ext = att.name.contains('.') ? att.name.split('.').last.toUpperCase() : '';
    final subtitle = [formatBytes(att.sizeBytes), if (ext.isNotEmpty && ext.length <= 5) ext].join('  ·  ');
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 2),
      child: Row(mainAxisSize: MainAxisSize.min, children: [
        Stack(
          alignment: Alignment.center,
          children: [
            Container(
              width: 48,
              height: 48,
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(12),
                gradient: LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: grad),
              ),
              child: Icon(_icon(att.kind), size: 24, color: Colors.white),
            ),
            // Download affordance overlay (Telegram-style), except for playable video.
            if (att.kind != FileKind.video)
              Container(
                width: 22,
                height: 22,
                decoration: BoxDecoration(color: Colors.black.withValues(alpha: 0.28), shape: BoxShape.circle),
                child: const Icon(Icons.arrow_downward_rounded, size: 15, color: Colors.white),
              ),
          ],
        ),
        const SizedBox(width: 10),
        Flexible(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(att.name, maxLines: 2, overflow: TextOverflow.ellipsis, style: tgText(14.5, weight: FontWeight.w600, letterSpacing: 0)),
              const SizedBox(height: 3),
              Text(subtitle, style: tgText(12.5, color: Tg.subtitle, letterSpacing: 0)),
            ],
          ),
        ),
      ]),
    );
  }

  IconData _icon(FileKind k) {
    switch (k) {
      case FileKind.video:
        return Icons.play_arrow_rounded;
      case FileKind.audio:
        return Icons.music_note_rounded;
      case FileKind.doc:
        return Icons.description_rounded;
      case FileKind.archive:
        return Icons.folder_zip_rounded;
      case FileKind.app:
        return Icons.android_rounded;
      default:
        return Icons.insert_drive_file_rounded;
    }
  }
}

/// Time + delivery ticks, sized to sit on the last line of a bubble.
/// Tick mapping (per the plan): sent = single ✓, delivered = ✓✓ green,
/// seen = ✓✓ blue. On an image scrim the ticks are white.
class _MetaLine extends StatelessWidget {
  final String time;
  final bool mine;
  final bool onImage;
  final _Tick tick;
  final bool edited;
  const _MetaLine({required this.time, required this.mine, this.onImage = false, this.tick = _Tick.none, this.edited = false});
  @override
  Widget build(BuildContext context) {
    final color = onImage ? Colors.white : (mine ? Tg.outgoingTime : Tg.incomingTime);
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        if (edited)
          Padding(
            padding: const EdgeInsets.only(right: 3),
            child: Text('edited', style: tgText(11, color: color, letterSpacing: 0).copyWith(fontStyle: FontStyle.italic)),
          ),
        Text(time, style: tgText(11.5, color: color, weight: FontWeight.w400, letterSpacing: 0)),
        if (tick != _Tick.none) ...[
          const SizedBox(width: 2),
          Icon(
            tick == _Tick.sent ? Icons.done_rounded : Icons.done_all_rounded,
            size: 15,
            color: onImage ? Colors.white : (tick == _Tick.seen ? Tg.accent : Tg.tick),
          ),
        ],
      ],
    );
  }
}

/// Telegram-style reaction chips below a bubble; tap toggles your reaction.
class _ReactionChips extends StatelessWidget {
  final List<Reaction> reactions;
  final ValueChanged<String> onTap;
  const _ReactionChips({required this.reactions, required this.onTap});
  @override
  Widget build(BuildContext context) {
    return Wrap(
      spacing: 4,
      runSpacing: 4,
      children: reactions.map((r) {
        final bg = r.reacted ? const Color(0x33007AFF) : Colors.white;
        return GestureDetector(
          onTap: () => onTap(r.emoji),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
            decoration: BoxDecoration(
              color: bg,
              borderRadius: BorderRadius.circular(12),
              border: Border.all(color: r.reacted ? Tg.accent : Tg.separator, width: 0.8),
            ),
            child: Row(mainAxisSize: MainAxisSize.min, children: [
              Text(r.emoji, style: const TextStyle(fontSize: 13)),
              const SizedBox(width: 3),
              Text('${r.count}', style: tgText(12.5, color: r.reacted ? Tg.accent : Tg.subtitle, weight: FontWeight.w600)),
            ]),
          ),
        );
      }).toList(),
    );
  }
}

/// The pinned-message bar shown under the header.
class _PinnedBar extends StatelessWidget {
  final Message message;
  final ValueChanged<String> onTap;
  const _PinnedBar({required this.message, required this.onTap});
  @override
  Widget build(BuildContext context) {
    final text = message.body.isEmpty ? 'Attachment' : message.body;
    return GestureDetector(
      onTap: () => onTap(message.id),
      child: Container(
        height: 44,
        padding: const EdgeInsets.symmetric(horizontal: 12),
        decoration: BoxDecoration(
          color: Tg.barBg,
          border: Border(bottom: BorderSide(color: Tg.barHairline, width: 0.5)),
        ),
        child: Row(children: [
          Icon(Icons.push_pin_rounded, size: 16, color: Tg.accent),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('Pinned message', style: tgText(12, color: Tg.accent, weight: FontWeight.w600)),
                Text(text, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(13.5, color: Tg.title)),
              ],
            ),
          ),
        ]),
      ),
    );
  }
}

/// The reply/edit context bar shown just above the composer.
class _ComposePreview extends StatelessWidget {
  final bool editing;
  final Message message;
  final VoidCallback onCancel;
  const _ComposePreview({required this.editing, required this.message, required this.onCancel});
  @override
  Widget build(BuildContext context) {
    final body = message.body.isEmpty ? 'Attachment' : message.body;
    return Container(
      padding: const EdgeInsets.fromLTRB(12, 6, 6, 6),
      decoration: BoxDecoration(
        color: Tg.barBg,
        border: Border(top: BorderSide(color: Tg.barHairline, width: 0.5)),
      ),
      child: Row(children: [
        Icon(editing ? Icons.edit_rounded : Icons.reply_rounded, size: 18, color: Tg.accent),
        const SizedBox(width: 10),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(editing ? 'Edit message' : 'Reply', style: tgText(12.5, color: Tg.accent, weight: FontWeight.w600)),
              Text(body, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(13.5, color: Tg.subtitle)),
            ],
          ),
        ),
        IconButton(onPressed: onCancel, icon: Icon(Icons.close_rounded, size: 20, color: Tg.icon)),
      ]),
    );
  }
}

/// Bottom sheet to pick a conversation to forward a message into.
class _ForwardSheet extends ConsumerWidget {
  final String myId;
  const _ForwardSheet({required this.myId});
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final convs = ref.watch(conversationsProvider);
    return SafeArea(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 12),
            child: Text('Forward to…', style: tgText(16, color: Tg.title, weight: FontWeight.w600)),
          ),
          const Divider(height: 1),
          Flexible(
            child: convs.when(
              loading: () => const Padding(padding: EdgeInsets.all(24), child: CircularProgressIndicator()),
              error: (_, _) => Padding(padding: const EdgeInsets.all(24), child: Text('Could not load chats', style: tgText(14, color: Tg.subtitle))),
              data: (list) => ListView(
                shrinkWrap: true,
                children: list
                    .map((c) => ListTile(
                          leading: TgAvatar(
                            label: c.displayTitle(myId),
                            size: 38,
                            imageUrl: c.isGroup
                                ? (c.hasAvatar ? ref.read(apiClientProvider).groupAvatarUrl(c.id) : null)
                                : c.other(myId)?.avatarUrl,
                          ),
                          title: Text(c.displayTitle(myId), style: tgText(16, color: Tg.title)),
                          onTap: () => Navigator.pop(context, c),
                        ))
                    .toList(),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _AttachmentImage extends StatelessWidget {
  final String url;
  final Map<String, String> headers;
  final String name;
  const _AttachmentImage({required this.url, required this.headers, required this.name});
  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(backgroundColor: Colors.black, foregroundColor: Colors.white, title: Text(name, style: tgText(16, color: Colors.white, weight: FontWeight.w600))),
      body: Center(
        child: InteractiveViewer(
          minScale: 1,
          maxScale: 5,
          child: CachedNetworkImage(imageUrl: url, httpHeaders: headers, fit: BoxFit.contain),
        ),
      ),
    );
  }
}

class _Composer extends StatelessWidget {
  final TextEditingController controller;
  final bool sending;
  final bool attaching;
  final VoidCallback onSend;
  final VoidCallback onAttach;
  final ValueChanged<String>? onChanged;
  final bool recording;
  final Duration recElapsed;
  final VoidCallback onMicTap;

  /// Opens the sticker picker. A sticker is sent immediately on pick — there is
  /// nothing to compose around it.
  final VoidCallback onStickerTap;
  final VoidCallback onCancelRec;
  final VoidCallback onSendRec;
  const _Composer({
    required this.controller,
    required this.sending,
    required this.attaching,
    required this.onSend,
    required this.onAttach,
    required this.recording,
    required this.recElapsed,
    required this.onMicTap,
    required this.onStickerTap,
    required this.onCancelRec,
    required this.onSendRec,
    this.onChanged,
  });

  String _fmt(Duration d) {
    final m = d.inMinutes.remainder(60).toString().padLeft(1, '0');
    final s = d.inSeconds.remainder(60).toString().padLeft(2, '0');
    return '$m:$s';
  }

  @override
  Widget build(BuildContext context) {
    return recording ? _recordingBar(context) : _normalBar(context);
  }

  // Recording bar: cancel (trash) · red dot + elapsed · send.
  Widget _recordingBar(BuildContext context) {
    return TgComposerShell(
      leading: [
        IconButton(
          onPressed: onCancelRec,
          visualDensity: VisualDensity.compact,
          tooltip: 'Cancel',
          icon: const Icon(Icons.delete_outline_rounded, color: Color(0xFFE53935), size: 24),
        ),
      ],
      field: Padding(
        padding: const EdgeInsets.only(bottom: 13),
        child: Row(
          children: [
            Container(width: 9, height: 9, decoration: const BoxDecoration(shape: BoxShape.circle, color: Color(0xFFE53935))),
            const SizedBox(width: 10),
            Text(_fmt(recElapsed), style: tgText(16, color: Tg.bubbleText)),
            const SizedBox(width: 10),
            Expanded(child: Text('Recording…', style: tgText(15, color: Tg.subtitle))),
          ],
        ),
      ),
      action: TgComposerAction(
        icon: Icons.arrow_upward_rounded,
        onTap: onSendRec,
        busy: attaching,
        tooltip: 'Send',
      ),
    );
  }

  Widget _normalBar(BuildContext context) {
    return TgComposerShell(
      field: TextField(
        controller: controller,
        minLines: 1,
        maxLines: 5,
        textInputAction: TextInputAction.newline,
        onChanged: onChanged,
        style: tgText(16.5, color: Tg.bubbleText),
        cursorColor: Tg.accent,
        decoration: InputDecoration(
          isDense: true,
          hintText: 'Message',
          hintStyle: tgText(16.5, color: Tg.placeholder),
          contentPadding: const EdgeInsets.fromLTRB(16, 14, 4, 15),
          border: InputBorder.none,
        ),
      ),
      trailing: [
        // One button for emoji and stickers — they do the same job, and two
        // adjacent icons made the reader guess which drawer a smiley lives in.
        GestureDetector(
          onTap: onStickerTap,
          behavior: HitTestBehavior.opaque,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(3, 12, 3, 13),
            child: Icon(Icons.emoji_emotions_outlined, color: Tg.icon, size: 24),
          ),
        ),
        // Mic lives in the capsule with the other input controls, but carries
        // the accent — with an empty field it is the action on offer, and a
        // grey mic sitting among grey siblings gave the reader nothing to aim
        // at. The reference makes its equivalent slot a filled accent circle;
        // this is that, scaled to sit inside the capsule instead of beside it.
        ValueListenableBuilder<TextEditingValue>(
          valueListenable: controller,
          builder: (_, value, _) => value.text.trim().isEmpty
              ? GestureDetector(
                  onTap: onMicTap,
                  behavior: HitTestBehavior.opaque,
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(3, 7, 3, 8),
                    child: Container(
                      width: 33,
                      height: 33,
                      alignment: Alignment.center,
                      decoration: BoxDecoration(shape: BoxShape.circle, color: Tg.accent.withValues(alpha: 0.13)),
                      child: Icon(Icons.mic_rounded, color: Tg.accent, size: 21),
                    ),
                  ),
                )
              : const SizedBox.shrink(),
        ),
        GestureDetector(
          onTap: attaching ? null : onAttach,
          behavior: HitTestBehavior.opaque,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(3, 12, 14, 13),
            child: attaching
                ? SizedBox(width: 24, height: 24, child: CircularProgressIndicator(strokeWidth: 2, color: Tg.icon))
                : Icon(Icons.attach_file_rounded, color: Tg.icon, size: 24),
          ),
        ),
      ],
      // The one accent circle is send, and nothing else. With the mic moved
      // inside, an empty field has no outside action, so the capsule simply
      // takes the width back rather than parking a disabled-looking button.
      action: ValueListenableBuilder<TextEditingValue>(
        valueListenable: controller,
        builder: (_, value, _) => value.text.trim().isNotEmpty || sending
            ? TgComposerAction(icon: Icons.arrow_upward_rounded, onTap: onSend, busy: sending, tooltip: 'Send')
            : const SizedBox.shrink(),
      ),
    );
  }
}

/// Voice-message playback bubble: a play/pause button + progress bar + time.
/// Lazily loads the audio (authed `/content` URL) on first play.
class _VoiceBubble extends StatefulWidget {
  final String url;
  final Map<String, String> headers;
  final bool mine;
  const _VoiceBubble({required this.url, required this.headers, required this.mine});

  @override
  State<_VoiceBubble> createState() => _VoiceBubbleState();
}

class _VoiceBubbleState extends State<_VoiceBubble> {
  final AudioPlayer _player = AudioPlayer();
  bool _loaded = false;
  bool _busy = false;

  @override
  void dispose() {
    _player.dispose();
    super.dispose();
  }

  Future<void> _toggle() async {
    if (_busy) return;
    try {
      if (!_loaded) {
        setState(() => _busy = true);
        await _player.setUrl(widget.url, headers: widget.headers);
        _loaded = true;
        if (mounted) setState(() => _busy = false);
      }
      if (_player.playing) {
        await _player.pause();
      } else {
        if (_player.processingState == ProcessingState.completed) {
          await _player.seek(Duration.zero);
        }
        await _player.play();
      }
    } catch (_) {
      if (mounted) {
        setState(() => _busy = false);
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not play voice message')));
      }
    }
  }

  String _fmt(Duration d) {
    final m = d.inMinutes.remainder(60).toString();
    final s = d.inSeconds.remainder(60).toString().padLeft(2, '0');
    return '$m:$s';
  }

  @override
  Widget build(BuildContext context) {
    // Readable against whatever the bubble turned out to be, rather than
    // assuming it. This was `mine ? white : accent`, from when the outgoing
    // bubble was a saturated green dark enough to carry white text; bubbles now
    // sit clear of the wallpaper on the LIGHT side in light mode, and white on
    // a near-white bubble left the play button and the label invisible.
    final bubble = widget.mine ? Tg.outgoing : Tg.incoming;
    final onLight = HSLColor.fromColor(bubble).lightness > 0.5;
    final tint = onLight ? Tg.accent : Colors.white;
    return SizedBox(
      width: 196,
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          GestureDetector(
            onTap: _toggle,
            child: Container(
              width: 40,
              height: 40,
              decoration: BoxDecoration(shape: BoxShape.circle, color: tint.withValues(alpha: 0.18)),
              child: _busy
                  ? Padding(padding: const EdgeInsets.all(11), child: CircularProgressIndicator(strokeWidth: 2, color: tint))
                  : StreamBuilder<PlayerState>(
                      stream: _player.playerStateStream,
                      builder: (_, snap) {
                        final playing = snap.data?.playing ?? false;
                        final done = snap.data?.processingState == ProcessingState.completed;
                        return Icon(playing && !done ? Icons.pause_rounded : Icons.play_arrow_rounded, color: tint, size: 24);
                      },
                    ),
            ),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: StreamBuilder<Duration>(
              stream: _player.positionStream,
              builder: (_, posSnap) {
                final pos = posSnap.data ?? Duration.zero;
                final total = _player.duration ?? Duration.zero;
                final frac = total.inMilliseconds == 0 ? 0.0 : (pos.inMilliseconds / total.inMilliseconds).clamp(0.0, 1.0);
                return Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    ClipRRect(
                      borderRadius: BorderRadius.circular(2),
                      child: LinearProgressIndicator(
                        value: _loaded && total.inMilliseconds > 0 ? frac : 0,
                        minHeight: 4,
                        backgroundColor: tint.withValues(alpha: 0.22),
                        valueColor: AlwaysStoppedAnimation<Color>(tint),
                      ),
                    ),
                    const SizedBox(height: 5),
                    Text(
                      _loaded && total > Duration.zero ? '${_fmt(pos)} / ${_fmt(total)}' : 'Voice message',
                      style: tgText(12, color: onLight ? Tg.subtitle : Colors.white70),
                    ),
                  ],
                );
              },
            ),
          ),
        ],
      ),
    );
  }
}
