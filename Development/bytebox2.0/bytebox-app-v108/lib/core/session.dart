import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'api_client.dart';
import 'models.dart';

class SessionState {
  final bool bootstrapping;
  final User? user;
  const SessionState({this.bootstrapping = true, this.user});

  bool get signedIn => user != null;

  SessionState copyWith({bool? bootstrapping, User? user, bool clearUser = false}) =>
      SessionState(
        bootstrapping: bootstrapping ?? this.bootstrapping,
        user: clearUser ? null : (user ?? this.user),
      );
}

class SessionController extends Notifier<SessionState> {
  ApiClient get _api => ref.read(apiClientProvider);

  @override
  SessionState build() {
    _bootstrap();
    return const SessionState();
  }

  Future<void> _bootstrap() async {
    if (!await _api.hasToken()) {
      state = state.copyWith(bootstrapping: false);
      return;
    }
    try {
      final user = await _api.me();
      state = SessionState(bootstrapping: false, user: user);
    } catch (_) {
      await _api.clearTokens();
      state = const SessionState(bootstrapping: false);
    }
  }

  void applyAuth(AuthResult result) {
    state = SessionState(bootstrapping: false, user: result.user);
  }

  Future<void> refreshUser() async {
    try {
      state = state.copyWith(user: await _api.me());
    } catch (_) {/* ignore */}
  }

  Future<void> signOut() async {
    await _api.logout();
    state = const SessionState(bootstrapping: false);
  }

  /// Drop to the signed-out state after a hard account delete (the API client has
  /// already deleted the account server-side and cleared the local tokens).
  void clearSession() {
    state = const SessionState(bootstrapping: false);
  }
}

final sessionProvider = NotifierProvider<SessionController, SessionState>(
  SessionController.new,
);
