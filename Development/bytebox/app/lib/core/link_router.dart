import 'package:flutter/material.dart';

import '../app/nav_state.dart';
import 'analytics.dart';
import '../features/account/account_screen.dart';
import '../features/chat/channel_view_screen.dart';
import '../features/chat/chat_thread_loader.dart';
import '../features/chat/contacts_screen.dart';
import '../features/market/market_screen.dart';
import '../features/market/refer_earn_screen.dart';
import '../features/market/sales_screen.dart';
import '../features/market/store_screen.dart';
import '../features/market/wallet_screen.dart';
import '../features/market/watch_earn_screen.dart';
import '../features/referral/referral_screen.dart';
import '../features/share/share_screen.dart';
import '../features/shared/shared_screen.dart';
import '../main.dart' show navigatorKey;

/// One parser for every in-app link, so the notification inbox, FCM taps and OS
/// deep links can never disagree about what a link means.
///
/// It speaks the link grammar the SERVER ALREADY STORES in `notifications.link`
/// (`/shares/<token>`, `/shared`, `/account`, `/account/referral`, `/requests`,
/// `/contacts`, `/home`, `/chat`, `/channels`) as well as the shorter public web/app forms
/// (`/s/<token>`, `bytebox://share/<token>`). That matters because there are
/// hundreds of thousands of historical rows already written with those exact
/// strings — teaching the client to read them is what makes the backlog
/// tappable without any migration.
///
/// Unknown links are reported as unhandled rather than guessed at, so a caller
/// can leave the user where they are instead of pushing a wrong screen.
class AppLinkRouter {
  /// Invite tokens (`/c/<t>` channel, `/g/<t>` group) need an authenticated API
  /// round trip to join before anything can be opened, so the router delegates
  /// rather than owning that logic. Set once by `ByteBoxApp`.
  ///
  /// This hook is what collapsed the two parsers into one. `/c/` and `/g/`
  /// previously existed ONLY in `main.dart`'s parser, so an invite arriving via
  /// a push dead-ended on the notification list, while the same URL from the OS
  /// worked fine.
  static void Function({String? channelToken, String? groupToken})? inviteHandler;

  /// `/r/<CODE>` has to stash the referral code before the signup form is built.
  /// Same story: the stash lived only in `main.dart`, so a referral link opened
  /// from a notification silently threw the code away.
  static void Function(String code)? referralHandler;

  /// When a link last opened something. AdsManager suppresses the app-open ad
  /// briefly after this: a notification tap that lands the user on a specific
  /// post must not be covered by a full-screen ad a second later.
  static DateTime? lastOpenedAt;

  /// Attempts to open [raw]. Returns true if it navigated (or if the link
  /// legitimately means "you are already there"), false if nothing matched.
  ///
  /// [source] is recorded with the event so link-grammar drift is visible in
  /// production: push | os | referrer | inbox.
  static bool open(String? raw, {String source = 'push'}) {
    final head = _headOf(raw);
    final target = _resolve(raw);
    if (target == null) {
      // Logged rather than guessed at, so a link format the server starts
      // emitting later shows up in a bug report instead of silently doing
      // nothing (which is exactly how this whole feature stayed broken).
      debugPrint('AppLinkRouter: no route for link "$raw"');
      Telemetry.deeplinkUnhandled(head, source);
      return false;
    }
    Telemetry.deeplinkOpened(head, source);
    lastOpenedAt = DateTime.now();
    if (target.action != null) {
      target.action!();
      return true;
    }
    if (target.builder != null) _push(target.builder!);
    return true;
  }

  /// The head segment alone, for telemetry. Never the full link: tokens and
  /// referral codes are identifiers and do not belong in an analytics row.
  static String _headOf(String? raw) {
    final segs = _segments(raw);
    return segs.isEmpty ? '(empty)' : segs.first.toLowerCase();
  }

  static List<String> _segments(String? raw) {
    if (raw == null) return const [];
    final link = raw.trim();
    if (link.isEmpty) return const [];
    final uri = Uri.tryParse(link);
    if (uri == null) return const [];
    return <String>[
      if (uri.scheme == 'bytebox' && uri.host.isNotEmpty) uri.host,
      ...uri.pathSegments.where((s) => s.isNotEmpty),
    ];
  }

  /// True when [raw] names a destination this router can open. Lets a caller
  /// decide whether to show a tap affordance before the user taps.
  static bool canOpen(String? raw) => _resolve(raw) != null;

  static _Target? _resolve(String? raw) {
    // For the custom scheme the host is really the first path segment
    // (bytebox://share/<token> parses as host 'share'), which is why segment
    // extraction is shared rather than inlined here.
    final segs = _segments(raw);
    if (segs.isEmpty) return null;

    final head = segs.first.toLowerCase();
    final arg = segs.length > 1 ? segs[1] : null;

    switch (head) {
      // A shared file. Both the plural the notification rows carry and the
      // short public forms land here.
      case 'shares':
      case 'share':
      case 's':
        if (arg == null || arg.isEmpty) return null;
        return _Target((_) => ShareScreen(token: arg));

      // "Someone saved your file" → the list of links you've shared.
      case 'shared':
        return _Target((_) => const SharedScreen());

      case 'account':
        // /account/referral is the only sub-page the server links to today.
        if (arg != null && arg.toLowerCase() == 'referral') {
          return _Target((_) => const ReferralScreen());
        }
        return _Target((_) => const AccountScreen());

      case 'referral':
      case 'referrals':
        return _Target((_) => const ReferralScreen());

      // Connection requests and accepted contacts share one screen.
      case 'requests':
      case 'contacts':
        return _Target((_) => const ContactsScreen());

      // `/chat/<conversationId>` is what chat + reaction pushes now carry, so a
      // tap lands in the conversation you were messaged in rather than a list.
      // The thread screen needs a full Conversation (not just an id) and there
      // is no single-conversation endpoint, so a loader resolves it from the
      // conversation list first.
      case 'chat':
      case 'chats':
        if (arg != null && arg.isNotEmpty) {
          return _Target((_) => ChatThreadLoader(conversationId: arg));
        }
        // Bare /chat SELECTS the Chats tab rather than stacking a duplicate
        // ChatsScreen on top of the shell.
        return _Target.tab(3, chatsSegment: 0);

      // `/channels/<id>` is what the server already writes for every per-channel
      // notification (new post, join approved, ownership transfer, comment on
      // your post, and more). `/channels/<id>/posts/<postId>` names a specific
      // post — the channel opens scrolled to it.
      //
      // A channel link builds the FULL stack (Telegram-style): the shell lands
      // on Chats → Channels segment, THEN the channel is pushed on top — so
      // back from the channel walks to the channels list, not to whatever
      // random screen the tap interrupted. Before this, the channel was pushed
      // over anything and back dropped the user "nowhere".
      //
      // Bare `/channels` means "go browse channels", so it SELECTS the Chats tab
      // on the Channels segment. It used to push a second ChatsScreen over the
      // shell, complete with its own state and a back button that dropped you
      // wherever you happened to have been — and this is the single most-sent
      // link in the product.
      case 'channel':
      case 'channels':
        if (arg != null && arg.isNotEmpty) {
          final postId = segs.length > 3 && segs[2].toLowerCase() == 'posts'
              ? segs[3]
              : null;
          final channelId = arg;
          return _Target.action(
              () => _openChannelStacked(channelId, postId: postId));
        }
        return _Target.tab(3, chatsSegment: 1);

      // The shell's own tabs, so a notification can put the user on a surface
      // instead of a pushed screen.
      case 'files':
        return _Target.tab(1);

      // `/store/<token>` is a marketplace store link (share sheet, web funnel,
      // install referrer). Bare `/store` means nothing — unhandled.
      case 'store':
        if (arg == null || arg.isEmpty) return null;
        return _Target((_) => StoreScreen(token: arg));

      // `/market/sales` is what the sale notification carries; bare `/market`
      // opens the marketplace surface itself.
      case 'market':
        if (arg != null && arg.toLowerCase() == 'sales') {
          return _Target((_) => const SalesScreen());
        }
        return _Target((_) => const MarketScreen());

      // `/earn` (Watch & Earn) and `/earn/refer` — the latter is what the
      // referral-bonus notification carries.
      case 'earn':
        if (arg != null && (arg.toLowerCase() == 'refer' || arg.toLowerCase() == 'referral')) {
          return _Target((_) => const ReferEarnScreen());
        }
        return _Target((_) => const WatchEarnScreen());

      // `/wallet` — coin credits, withdrawal decisions.
      case 'wallet':
        return _Target((_) => const WalletScreen());

      // `/r/<CODE>` — a referral link. The stash used to live only in the OS
      // deep-link handler, so the SAME url opened from a notification threw the
      // code away and just showed the user their own invite screen. Now both
      // paths run the identical handler.
      case 'r':
        if (arg == null || arg.isEmpty) return null;
        final code = arg;
        final refer = referralHandler;
        if (refer == null) return _Target((_) => const ReferEarnScreen());
        return _Target.action(() => refer(code));

      // Invite tokens. `/c/<t>` joins a channel then opens it; `/g/<t>` joins a
      // group then opens the thread. Both existed only in the OS parser before,
      // so every invite arriving through a push dead-ended.
      case 'c':
      case 'g':
        if (arg == null || arg.isEmpty) return null;
        final invite = inviteHandler;
        if (invite == null) return null;
        final token = arg;
        final isChannel = head == 'c';
        return _Target.action(() => invite(
              channelToken: isChannel ? token : null,
              groupToken: isChannel ? null : token,
            ));

      // The welcome notification points at the home tab. This used to resolve
      // to "recognised, navigate nowhere", which meant the very first
      // notification a user ever received did nothing at all when tapped.
      case 'home':
        return _Target.tab(0);
    }
    return null;
  }

  /// Pushes once the Navigator exists. A tap that arrives during cold start
  /// (killed-app notification tap) lands before the first frame, so retry
  /// across frames instead of dropping the route.
  static void _push(WidgetBuilder builder, [int attempt = 0]) {
    final nav = navigatorKey.currentState;
    if (nav == null) {
      if (attempt >= 10) return;
      WidgetsBinding.instance.addPostFrameCallback((_) => _push(builder, attempt + 1));
      return;
    }
    nav.push(MaterialPageRoute(builder: builder));
  }
}

class _Target {
  final WidgetBuilder? builder; // null = recognized, but no screen to push
  final void Function()? action; // runs instead of pushing (tab switch, invite)
  const _Target(this.builder) : action = null;
  const _Target._action(this.action) : builder = null;

  /// Selects a shell tab instead of stacking a screen. Retries across frames
  /// because a cold-start notification tap arrives before the shell mounts, and
  /// dropping it there is how `/home` and bare `/channels` came to be no-ops.
  factory _Target.tab(int index, {int? chatsSegment}) =>
      _Target._action(() => _selectTabWhenReady(index, chatsSegment));

  factory _Target.action(void Function() run) => _Target._action(run);
}

void _selectTabWhenReady(int index, int? chatsSegment, [int attempt = 0]) {
  if (selectTab(index, chatsSegment: chatsSegment)) {
    // The shell is behind any screens a previous link pushed, so surface it.
    navigatorKey.currentState?.popUntil((r) => r.isFirst);
    return;
  }
  if (attempt >= 10) return;
  WidgetsBinding.instance.addPostFrameCallback(
      (_) => _selectTabWhenReady(index, chatsSegment, attempt + 1));
}

/// Channel notification tap → the whole route, not just the leaf: shell on
/// Chats → Channels segment, existing pushed screens cleared, then the channel
/// on top (scrolled to [postId] when one was named). Back = channels list.
/// Retries across frames for the cold-start tap, like every other target here.
void _openChannelStacked(String channelId, {String? postId, int attempt = 0}) {
  final nav = navigatorKey.currentState;
  if (nav == null || !selectTab(3, chatsSegment: 1)) {
    if (attempt >= 10) return;
    WidgetsBinding.instance.addPostFrameCallback(
        (_) => _openChannelStacked(channelId, postId: postId, attempt: attempt + 1));
    return;
  }
  nav.popUntil((r) => r.isFirst);
  nav.push(MaterialPageRoute(
      builder: (_) =>
          ChannelViewScreen(channelId: channelId, focusPostId: postId)));
}
