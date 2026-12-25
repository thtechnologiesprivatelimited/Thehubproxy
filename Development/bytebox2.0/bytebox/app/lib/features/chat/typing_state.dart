import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/session.dart';
import 'realtime.dart';

/// Who is currently typing, per conversation — for the chat LIST.
///
/// The thread screen tracks its own peer's typing directly from the socket,
/// because it needs nothing else and already listens. The list cannot do that:
/// it has to know about every conversation at once, including ones whose thread
/// has never been opened, so the state has to outlive any single screen. This
/// provider owns it app-wide and feeds every row.
///
/// Values are the typing user's id rather than a bare flag, so a group row can
/// say WHO is typing instead of an anonymous "someone is".
class TypingConversations extends Notifier<Map<String, String>> {
  /// One expiry per conversation. A 'typing:false' normally arrives ~3s after
  /// the last keystroke, but it travels over the same socket that just went
  /// down when someone walks into a lift — and a row stuck on "typing…"
  /// forever is worse than one that stops a little early. Six seconds matches
  /// the thread screen's own safety net, so the two surfaces can't disagree
  /// about whether the same person is still typing.
  final Map<String, Timer> _expiry = {};

  static const _ttl = Duration(seconds: 6);

  @override
  Map<String, String> build() {
    final sub = ref.watch(realtimeEventsProvider).listen(_onEvent);
    ref.onDispose(() {
      sub.cancel();
      for (final t in _expiry.values) {
        t.cancel();
      }
      _expiry.clear();
    });
    return const {};
  }

  void _onEvent(Map<String, dynamic> e) {
    final convId = e['conversation_id'] as String?;
    if (convId == null) return;
    switch (e['type']) {
      case 'typing':
        final uid = e['user_id'] as String?;
        if (uid == null) return;
        // Our own echo would put "typing…" on the row for the message we are
        // ourselves composing.
        if (uid == ref.read(myUserIdProvider)) return;
        e['on'] == true ? _start(convId, uid) : _stop(convId);
      case 'message':
        // Their message arriving is proof they stopped typing, and it beats the
        // 'typing:false' there by a frame. Without this the row shows "typing…"
        // sitting directly above the message that was just sent.
        _stop(convId);
    }
  }

  void _start(String convId, String userId) {
    _expiry[convId]?.cancel();
    _expiry[convId] = Timer(_ttl, () => _stop(convId));
    if (state[convId] != userId) state = {...state, convId: userId};
  }

  void _stop(String convId) {
    _expiry.remove(convId)?.cancel();
    if (!state.containsKey(convId)) return;
    state = {...state}..remove(convId);
  }
}

final typingConversationsProvider =
    NotifierProvider<TypingConversations, Map<String, String>>(TypingConversations.new);
