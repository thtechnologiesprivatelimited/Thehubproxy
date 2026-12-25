import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:in_app_review/in_app_review.dart';

import '../../core/analytics.dart';
import '../../core/api_client.dart';

/// Asks Play for a store rating at a moment the user is likely to be happy:
/// just after they finished watching something.
///
/// ## What this deliberately does NOT do
///
/// It does not say "give us 5 stars", it does not offer anything in return, and
/// it does not ask how the user feels first. All three are off the table:
///
///  - Play's Ratings and Reviews policy forbids incentivising reviews and
///    forbids soliciting *positive* ratings specifically. Either one is grounds
///    for suspension, which would cost far more than the extra reviews are
///    worth — especially with an AdMob policy review already open on this app.
///  - It is also not technically possible: [InAppReview.requestReview] hands
///    control to Google, which draws its OWN sheet. There is no custom copy to
///    write, and the API returns nothing about whether the user rated or what
///    score they gave — so a reward could not be gated on it even if policy
///    allowed one.
///
/// The lever that IS available is timing and volume of the ask, which is what
/// this tunes. If you want to reward users for feedback, reward them for
/// feedback given INSIDE the app; that is unrelated to the store listing and
/// carries no policy risk.
///
/// Play itself also enforces a quota and may show nothing at all. That is
/// normal and undetectable, so this never blocks or retries on "nothing
/// happened".
class RatingPrompt {
  RatingPrompt._();

  /// Watches before the first ask. Someone who has watched a few things has
  /// gotten value; someone on their first video has not.
  static const _minWatches = 3;

  /// Ask at most this often. Play's own quota is stricter still, so this is
  /// about not burning the ask, not about rate limiting the API.
  static const _cooldown = Duration(days: 60);

  static const _kWatches = 'rating.watches';
  static const _kLastAsk = 'rating.last_ask_at';

  static bool _asking = false;

  /// Call when the user finishes watching something. Cheap and self-gating —
  /// it counts the watch, and only occasionally turns that into an ask.
  static Future<void> onContentWatched(WidgetRef ref) async {
    if (!Platform.isAndroid) return; // iOS build has no store presence yet
    if (_asking) return;
    final store = ref.read(secureStorageProvider);

    int watches;
    DateTime? lastAsk;
    try {
      watches = (int.tryParse(await store.read(key: _kWatches) ?? '') ?? 0) + 1;
      await store.write(key: _kWatches, value: '$watches');
      lastAsk = DateTime.tryParse(await store.read(key: _kLastAsk) ?? '');
    } catch (_) {
      return; // storage down: never risk asking on every video
    }

    if (watches < _minWatches) return;
    if (lastAsk != null && DateTime.now().difference(lastAsk) < _cooldown) return;

    _asking = true;
    try {
      final review = InAppReview.instance;
      if (!await review.isAvailable()) return;
      // Record BEFORE requesting: the call returns as soon as it hands over to
      // Play, and if the process dies mid-sheet we must not ask again tomorrow.
      try {
        await store.write(key: _kLastAsk, value: DateTime.now().toIso8601String());
      } catch (_) {/* best effort */}
      Telemetry.log('rating.prompt', {'watches': watches});
      await review.requestReview();
    } catch (_) {
      // Play not installed, quota exhausted, anything else — silently fine.
    } finally {
      _asking = false;
    }
  }
}
