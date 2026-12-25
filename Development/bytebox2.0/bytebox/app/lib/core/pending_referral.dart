import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'api_client.dart' show secureStorageProvider;

/// A referral code captured from a link before the user had an account.
///
/// The whole point of a referral LINK is that the friend never types a code:
/// they tap `byteboxapp.com/r/<CODE>`, land in the app (or install it first,
/// in which case the Play install referrer replays the link), and the signup
/// form already knows the code. That hand-off can cross a cold start, the
/// onboarding flow and the consent gate, so it has to be durable — hence
/// secure storage rather than an in-memory provider.
///
/// It is consumed exactly once, at register, then cleared.
class PendingReferral {
  PendingReferral(this._ref);
  final Ref _ref;

  static const _key = 'referral.pending';

  /// Normalised the same way the server compares codes (upper-case, trimmed).
  static String normalize(String raw) => raw.trim().toUpperCase();

  Future<void> save(String code) async {
    final c = normalize(code);
    if (c.isEmpty || c.length > 32) return;
    try {
      await _ref.read(secureStorageProvider).write(key: _key, value: c);
    } catch (_) {/* best effort — the manual code field still works */}
  }

  Future<String?> read() async {
    try {
      final v = await _ref.read(secureStorageProvider).read(key: _key);
      if (v == null || v.isEmpty) return null;
      return v;
    } catch (_) {
      return null;
    }
  }

  Future<void> clear() async {
    try {
      await _ref.read(secureStorageProvider).delete(key: _key);
    } catch (_) {/* best effort */}
  }
}

final pendingReferralProvider = Provider<PendingReferral>(PendingReferral.new);
