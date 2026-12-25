import 'dart:async';
import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:web_socket_channel/io.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';

/// A single app-wide WebSocket connection to /v1/ws that streams realtime
/// events (new messages, new channel posts). Reconnects with backoff and
/// re-reads the bearer token on each attempt so it survives token refresh.
class RealtimeClient {
  final ApiClient _api;
  IOWebSocketChannel? _ch;
  StreamSubscription<dynamic>? _sub;
  final _events = StreamController<Map<String, dynamic>>.broadcast();
  bool _closed = false;
  int _attempt = 0;

  RealtimeClient(this._api) {
    _connect();
  }

  Stream<Map<String, dynamic>> get events => _events.stream;

  /// Sends a client→server frame (best-effort; dropped if the socket is down).
  void send(Map<String, dynamic> frame) {
    try {
      _ch?.sink.add(jsonEncode(frame));
    } catch (_) {/* socket closed mid-send */}
  }

  /// Tells the other members of [conversationId] that we are (or stopped) typing.
  void sendTyping(String conversationId, bool on) =>
      send({'type': 'typing', 'conversation_id': conversationId, 'on': on});

  /// Acknowledges that messages up to [seq] in [conversationId] reached us, so the
  /// sender can paint the ✓✓ (delivered) tick.
  void sendDelivered(String conversationId, int seq) =>
      send({'type': 'delivered', 'conversation_id': conversationId, 'seq': seq});

  Future<void> _connect() async {
    if (_closed) return;
    try {
      final token = await _api.accessToken();
      if (token == null) {
        _scheduleReconnect();
        return;
      }
      final ch = IOWebSocketChannel.connect(
        Uri.parse(_api.wsUrl()),
        headers: {'Authorization': 'Bearer $token'},
        pingInterval: const Duration(seconds: 25),
      );
      _ch = ch;
      _sub = ch.stream.listen(
        (data) {
          _attempt = 0;
          try {
            final m = jsonDecode(data as String);
            if (m is Map<String, dynamic>) _events.add(m);
          } catch (_) {/* ignore malformed frame */}
        },
        onDone: _scheduleReconnect,
        onError: (_) => _scheduleReconnect(),
        cancelOnError: true,
      );
    } catch (_) {
      _scheduleReconnect();
    }
  }

  void _scheduleReconnect() {
    if (_closed) return;
    _sub?.cancel();
    _ch = null;
    _attempt = (_attempt + 1).clamp(1, 6);
    const backoff = [1, 2, 4, 8, 15, 30];
    Future.delayed(Duration(seconds: backoff[_attempt - 1]), _connect);
  }

  void dispose() {
    _closed = true;
    _sub?.cancel();
    _ch?.sink.close();
    _events.close();
  }
}

/// App-wide realtime connection. Kept alive while anything watches it.
final realtimeProvider = Provider<RealtimeClient>((ref) {
  final c = RealtimeClient(ref.read(apiClientProvider));
  ref.onDispose(c.dispose);
  return c;
});

/// The realtime event stream, as its own provider.
///
/// Consumers that only read events go through this rather than reaching for the
/// client itself, so a test can supply a plain StreamController and exercise
/// event handling without a socket, a token or an ApiClient.
final realtimeEventsProvider = Provider<Stream<Map<String, dynamic>>>(
  (ref) => ref.watch(realtimeProvider).events,
);

final conversationsProvider = FutureProvider.autoDispose<List<Conversation>>(
  (ref) => ref.read(apiClientProvider).listConversations(),
);

/// Total unread messages across all conversations — drives the Chats-tab badge.
/// Recomputes whenever the conversation list refreshes (e.g. a realtime message).
final chatUnreadProvider = Provider.autoDispose<int>((ref) {
  final convos = ref.watch(conversationsProvider).asData?.value ?? const <Conversation>[];
  var total = 0;
  for (final c in convos) {
    total += c.unread;
  }
  return total;
});

final myChannelsProvider = FutureProvider.autoDispose<List<Channel>>(
  (ref) => ref.read(apiClientProvider).listChannels(),
);

final discoverChannelsProvider = FutureProvider.autoDispose<List<Channel>>(
  (ref) => ref.read(apiClientProvider).listChannels(discover: true),
);

final blockedUsersProvider = FutureProvider.autoDispose<List<RelationUser>>(
  (ref) => ref.read(apiClientProvider).listBlocks(),
);

final contactsProvider = FutureProvider.autoDispose<List<RelationUser>>(
  (ref) => ref.read(apiClientProvider).listContacts(),
);
