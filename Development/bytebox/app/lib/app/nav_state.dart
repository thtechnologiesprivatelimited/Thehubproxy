import 'package:flutter_riverpod/flutter_riverpod.dart';

/// Shell navigation state, lifted out of `_HomeShellState` so something outside
/// the widget tree can drive it.
///
/// Before this existed the selected tab was a private `_index` field, which
/// meant a notification tap had no way to select a tab. Both deep-link parsers
/// could only `Navigator.push` a full screen ON TOP of the shell, so:
///   • `/home` resolved to "recognised, do nothing" — the welcome notification
///     did literally nothing when tapped;
///   • bare `/channels`, the single most-sent link in the product, opened a
///     SECOND `ChatsScreen` stacked over the app, with its own state and a back
///     button that dumped you wherever you happened to be.
///
/// Riverpod 3.3.2 has no `StateProvider`, so these are `Notifier`s. Writing to
/// one during a build throws, which is why `HomeShell` consumes them in a
/// post-frame callback rather than inline in `build`.
class HomeTab extends Notifier<int> {
  @override
  int build() => 0;

  /// Tab indexes match `HomeShell`'s children: 0 Home, 1 Files, 2 Market/ByteAI,
  /// 3 Chats, 4 Me.
  void select(int index) {
    if (index < 0 || index > 4) return;
    state = index;
  }
}

/// Which segment the Chats tab shows: 0 = Chats, 1 = Channels. A channel push
/// needs to land on Channels, a message push on Chats.
class ChatsSegment extends Notifier<int> {
  @override
  int build() => 0;

  void select(int index) {
    if (index < 0 || index > 1) return;
    state = index;
  }
}

final homeTabProvider = NotifierProvider<HomeTab, int>(HomeTab.new);
final chatsSegmentProvider =
    NotifierProvider<ChatsSegment, int>(ChatsSegment.new);

/// Set by `ByteBoxApp` once a `ProviderContainer` exists, so the static link
/// router (which has no `Ref`) can still switch tabs. Null before the first
/// frame, which is exactly when a cold-start deep link arrives — callers retry
/// across frames rather than dropping the route.
ProviderContainer? appContainer;

/// Selects a shell tab, optionally a Chats segment. Returns false when the app
/// is not far enough along to have a container yet.
bool selectTab(int tab, {int? chatsSegment}) {
  final c = appContainer;
  if (c == null) return false;
  if (chatsSegment != null) {
    c.read(chatsSegmentProvider.notifier).select(chatsSegment);
  }
  c.read(homeTabProvider.notifier).select(tab);
  return true;
}
