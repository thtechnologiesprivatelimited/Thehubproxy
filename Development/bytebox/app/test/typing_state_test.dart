import 'dart:async';

import 'package:bytebox_app/core/session.dart';
import 'package:bytebox_app/features/chat/realtime.dart';
import 'package:bytebox_app/features/chat/typing_state.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';

/// Drives the provider from a plain stream — no socket, no session.
({ProviderContainer container, StreamController<Map<String, dynamic>> events}) _harness({
  String? me = 'me',
}) {
  final events = StreamController<Map<String, dynamic>>.broadcast();
  final container = ProviderContainer(overrides: [
    realtimeEventsProvider.overrideWithValue(events.stream),
    myUserIdProvider.overrideWithValue(me),
  ]);
  // Listen so the notifier is built and subscribed before any event is sent.
  container.listen(typingConversationsProvider, (_, _) {});
  addTearDown(container.dispose);
  addTearDown(events.close);
  return (container: container, events: events);
}

Map<String, String> _state(ProviderContainer c) => c.read(typingConversationsProvider);

/// Lets the broadcast stream deliver.
Future<void> _settle() => Future<void>.delayed(Duration.zero);

void main() {
  group('typing in the chat list', () {
    test('a peer typing marks their conversation, and stopping clears it', () async {
      final h = _harness();
      h.events.add({'type': 'typing', 'conversation_id': 'c1', 'user_id': 'them', 'on': true});
      await _settle();
      expect(_state(h.container), {'c1': 'them'});

      h.events.add({'type': 'typing', 'conversation_id': 'c1', 'user_id': 'them', 'on': false});
      await _settle();
      expect(_state(h.container), isEmpty);
    });

    test('conversations are independent', () async {
      final h = _harness();
      h.events.add({'type': 'typing', 'conversation_id': 'c1', 'user_id': 'a', 'on': true});
      h.events.add({'type': 'typing', 'conversation_id': 'c2', 'user_id': 'b', 'on': true});
      await _settle();
      expect(_state(h.container), {'c1': 'a', 'c2': 'b'});

      // Stopping one must not clear the other.
      h.events.add({'type': 'typing', 'conversation_id': 'c1', 'user_id': 'a', 'on': false});
      await _settle();
      expect(_state(h.container), {'c2': 'b'});
    });

    test('our own typing never lands on our own row', () async {
      final h = _harness(me: 'me');
      h.events.add({'type': 'typing', 'conversation_id': 'c1', 'user_id': 'me', 'on': true});
      await _settle();
      expect(_state(h.container), isEmpty,
          reason: 'the row would say "typing…" about the message we are composing ourselves');
    });

    test('their message clears the indicator, so it never sits above the message', () async {
      final h = _harness();
      h.events.add({'type': 'typing', 'conversation_id': 'c1', 'user_id': 'them', 'on': true});
      await _settle();
      expect(_state(h.container), isNotEmpty);

      h.events.add({'type': 'message', 'conversation_id': 'c1'});
      await _settle();
      expect(_state(h.container), isEmpty);
    });

    test('the indicator expires on its own when no stop frame arrives', () {
      // The socket can die between "started typing" and "stopped", which would
      // otherwise leave the row reading "typing…" until the app restarts.
      fakeAsync((async) {
        final events = StreamController<Map<String, dynamic>>.broadcast();
        final container = ProviderContainer(overrides: [
          realtimeEventsProvider.overrideWithValue(events.stream),
          myUserIdProvider.overrideWithValue('me'),
        ]);
        container.listen(typingConversationsProvider, (_, _) {});

        events.add({'type': 'typing', 'conversation_id': 'c1', 'user_id': 'them', 'on': true});
        async.flushMicrotasks();
        expect(_state(container), isNotEmpty);

        async.elapse(const Duration(seconds: 5));
        expect(_state(container), isNotEmpty, reason: 'still typing 5s in — must not flicker off early');

        async.elapse(const Duration(seconds: 2));
        expect(_state(container), isEmpty, reason: 'no stop frame arrived; it has to time out');

        container.dispose();
        events.close();
      });
    });

    test('a fresh keystroke extends the window rather than letting it lapse', () {
      fakeAsync((async) {
        final events = StreamController<Map<String, dynamic>>.broadcast();
        final container = ProviderContainer(overrides: [
          realtimeEventsProvider.overrideWithValue(events.stream),
          myUserIdProvider.overrideWithValue('me'),
        ]);
        container.listen(typingConversationsProvider, (_, _) {});

        events.add({'type': 'typing', 'conversation_id': 'c1', 'user_id': 'them', 'on': true});
        async.flushMicrotasks();
        async.elapse(const Duration(seconds: 5));

        // Someone typing a long message keeps sending 'on' frames.
        events.add({'type': 'typing', 'conversation_id': 'c1', 'user_id': 'them', 'on': true});
        async.flushMicrotasks();
        async.elapse(const Duration(seconds: 4));
        expect(_state(container), isNotEmpty,
            reason: '9s after the first frame but only 4s after the last — still typing');

        container.dispose();
        events.close();
      });
    });
  });
}
