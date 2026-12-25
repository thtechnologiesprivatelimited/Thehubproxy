import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../features/billing/purchases_service.dart';
import '../features/market/coins_service.dart';
import 'api_client.dart';
import 'models.dart';

class SessionState {
  final bool bootstrapping;
  final User? user;

  /// Tokens exist but the restore call failed for a NON-auth reason (offline,
  /// timeout, 5xx). This is "signed in, can't reach the server" — RootGate must
  /// show a retry screen for it, never the sign-in form: dumping an offline
  /// subscriber onto AuthScreen reads as "my account is gone".
  final bool bootstrapFailed;
  const SessionState(
      {this.bootstrapping = true, this.user, this.bootstrapFailed = false});

  bool get signedIn => user != null;

  SessionState copyWith(
          {bool? bootstrapping,
          User? user,
          bool clearUser = false,
          bool? bootstrapFailed}) =>
      SessionState(
        bootstrapping: bootstrapping ?? this.bootstrapping,
        user: clearUser ? null : (user ?? this.user),
        bootstrapFailed: bootstrapFailed ?? this.bootstrapFailed,
      );
}

class SessionController extends Notifier<SessionState> {
  ApiClient get _api => ref.read(apiClientProvider);

  @override
  SessionState build() {
    _bootstrap();
    return const SessionState();
  }

  /// Bind (or unbind) RevenueCat to the current account.
  ///
  /// Every path that changes who is signed in goes through here, because
  /// RevenueCat must be operating as our user UUID before any purchase: the
  /// billing webhook matches an entitlement to an account by parsing
  /// `app_user_id`, so a purchase made while RevenueCat is still anonymous is
  /// charged by Google and can never be granted.
  ///
  /// Fire-and-forget and non-throwing on purpose — sign-in must never fail
  /// because the store SDK is unhappy. `PurchasesService.ensureIdentified()`
  /// re-checks (and re-binds) immediately before a purchase, so this is the
  /// fast path, not the guarantee.
  void _syncBillingIdentity(User? user) {
    final purchases = ref.read(purchasesServiceProvider);
    if (!purchases.available) return;
    if (user == null) {
      unawaited(purchases.forget());
    } else {
      unawaited(purchases.identify(user.id));
    }
  }

  Future<void> _bootstrap() async {
    if (!await _api.hasToken()) {
      state = state.copyWith(bootstrapping: false);
      return;
    }
    User? restored;
    var authFailed = false;
    try {
      restored = await _api.me();
      state = SessionState(bootstrapping: false, user: restored);
    } on DioException catch (e) {
      // Only a genuine auth rejection may destroy the session. A bare catch
      // here also caught offline launches and timeouts, deleting both tokens
      // and signing the user out permanently for having no signal.
      if (e.response?.statusCode == 401) {
        authFailed = true;
        await _api.clearTokens();
        state = const SessionState(bootstrapping: false);
      } else {
        state = state.copyWith(bootstrapping: false, bootstrapFailed: true);
      }
    } catch (_) {
      state = state.copyWith(bootstrapping: false, bootstrapFailed: true);
    }
    // Outside the try: a store-SDK failure must never land in the catch above
    // and sign the user out. Only drop the RevenueCat binding on a real auth
    // failure — not on a transient network error.
    if (restored != null) {
      _syncBillingIdentity(restored);
    } else if (authFailed) {
      _syncBillingIdentity(null);
    }
    // Finish any purchase that was paid for but never confirmed (app killed
    // mid-flow, or a Play PENDING transaction that settled while away).
    unawaited(ref.read(purchasesServiceProvider).reconcilePendingPurchase());
    // Same for ByteCoin pack purchases (their markers are per-attempt keys).
    unawaited(ref.read(coinsServiceProvider).reconcilePending());
  }

  /// Re-run the session restore after a failed offline/timeout bootstrap.
  /// Safe to call repeatedly; no-ops unless the failed state is showing.
  Future<void> retryBootstrap() async {
    if (!state.bootstrapFailed || state.signedIn) return;
    state = const SessionState(bootstrapping: true);
    await _bootstrap();
  }

  void applyAuth(AuthResult result) {
    state = SessionState(bootstrapping: false, user: result.user);
    _syncBillingIdentity(result.user);
  }

  Future<void> refreshUser() async {
    try {
      final user = await _api.me();
      // An in-flight /me started before sign-out still returns 200 (logout only
      // revokes the refresh token; the access JWT stays valid until expiry).
      // copyWith can set a user but never clear one, so without this guard a
      // late response resurrects the signed-out session AND re-binds
      // RevenueCat to the account the user just left. refreshUser runs after
      // every completed upload, so the window is hit often.
      if (!state.signedIn) return;
      state = state.copyWith(user: user);
      // Retries the binding if it failed at bootstrap (offline, SDK not ready).
      _syncBillingIdentity(user);
    } catch (_) {/* ignore */}
  }

  Future<void> signOut() async {
    await _api.logout();
    state = const SessionState(bootstrapping: false);
    _syncBillingIdentity(null);
  }

  /// Drop to the signed-out state after a hard account delete (the API client has
  /// already deleted the account server-side and cleared the local tokens).
  void clearSession() {
    state = const SessionState(bootstrapping: false);
    _syncBillingIdentity(null);
  }
}

final sessionProvider = NotifierProvider<SessionController, SessionState>(
  SessionController.new,
);

/// The signed-in user's id, or null when signed out.
///
/// Surfaces that only need to answer "is this me?" read this instead of the
/// whole session, so they can be exercised without standing one up — building
/// the real SessionController kicks off bootstrap IO.
final myUserIdProvider = Provider<String?>((ref) => ref.watch(sessionProvider).user?.id);
