import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geolocator/geolocator.dart';

import '../../core/api_client.dart';

/// My active live-location shares. While the app runs, each share streams GPS
/// fixes to the server (throttled), which fans them to members as
/// `message_edited` events so every bubble repaints in place. State = the set
/// of message ids I'm currently sharing (drives the bubble's Stop button).
/// Updates pause while the app is backgrounded — no foreground service (v1).
class LiveLocationService extends Notifier<Set<String>> {
  final _shares = <String, _Share>{};

  @override
  Set<String> build() => const {};

  ApiClient get _api => ref.read(apiClientProvider);

  bool isSharing(String messageId) => state.contains(messageId);

  /// Starts posting my position to [messageId] until [until] (or stop()).
  void start({required String convId, required String messageId, required DateTime until}) {
    _shares.remove(messageId)?.cancel();
    final s = _Share(convId, messageId);
    _shares[messageId] = s;
    s.sub = Geolocator.getPositionStream(
      locationSettings: const LocationSettings(accuracy: LocationAccuracy.high, distanceFilter: 12),
    ).listen((pos) => _post(s, pos));
    final left = until.difference(DateTime.now());
    s.expiry = Timer(left.isNegative ? Duration.zero : left, () => _end(messageId, notifyServer: false));
    state = {...state, messageId};
  }

  Future<void> _post(_Share s, Position pos) async {
    final now = DateTime.now();
    if (s.lastPost != null && now.difference(s.lastPost!) < const Duration(seconds: 10)) return;
    s.lastPost = now;
    try {
      await _api.updateLiveLocation(s.convId, s.messageId, lat: pos.latitude, lng: pos.longitude);
    } catch (_) {/* transient — the next fix retries */}
  }

  /// User-initiated stop: ends the share for everyone right now.
  Future<void> stop(String messageId) => _end(messageId, notifyServer: true);

  Future<void> _end(String messageId, {required bool notifyServer}) async {
    final s = _shares.remove(messageId);
    if (s == null) return;
    s.cancel();
    state = {...state}..remove(messageId);
    if (notifyServer) {
      try {
        await _api.updateLiveLocation(s.convId, s.messageId, stop: true);
      } catch (_) {/* receivers still expire it at live_until */}
    }
  }
}

class _Share {
  final String convId;
  final String messageId;
  StreamSubscription<Position>? sub;
  Timer? expiry;
  DateTime? lastPost;
  _Share(this.convId, this.messageId);

  void cancel() {
    sub?.cancel();
    expiry?.cancel();
  }
}

final liveLocationProvider = NotifierProvider<LiveLocationService, Set<String>>(LiveLocationService.new);
