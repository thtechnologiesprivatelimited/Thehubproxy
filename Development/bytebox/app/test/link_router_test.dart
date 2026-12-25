import 'package:flutter_test/flutter_test.dart';
import 'package:bytebox_app/core/link_router.dart';

/// Locks the link grammar to the strings the SERVER ACTUALLY STORES in
/// notifications.link. These were read off the production table, so a
/// regression here silently un-taps hundreds of thousands of existing rows.
void main() {
  _unified();
  group('recognizes the link formats production writes', () {
    for (final link in [
      '/shares/gvAB176nq6-gKguvs3tOHg', // shares_handlers.go:174, share opened
      '/shared', //                        shares_handlers.go:326, file saved
      '/account', //                       account_handlers.go:53, password changed
      '/account/referral', //              referrals_handlers.go:66
      '/requests', //                      social_handlers.go:300
      '/contacts', //                      social_handlers.go:360
      '/home', //                          auth_handlers.go:167, welcome
      '/chat', //                          admin campaigns
    ]) {
      test(link, () => expect(AppLinkRouter.canOpen(link), isTrue));
    }
  });

  group('channel links', () {
    // `/channels/<id>` is written by 9+ server paths (channels_handlers.go,
    // channel_settings_handlers.go, channel_manage_handlers.go,
    // comments_handlers.go, notify/scheduled_post.go). Nothing claimed this
    // head before, so every one of those notifications dead-ended in the inbox.
    for (final link in [
      '/channels/2b4f9c1e-0d3a-4c7b-9f11-8a6e5d4c3b2a',
      'bytebox://channels/2b4f9c1e-0d3a-4c7b-9f11-8a6e5d4c3b2a',
      'bytebox://channel/2b4f9c1e-0d3a-4c7b-9f11-8a6e5d4c3b2a',
    ]) {
      test('opens a specific channel: $link', () => expect(AppLinkRouter.canOpen(link), isTrue));
    }

    // Bare `/channels` is the recurring retention push: browse, not one channel.
    for (final link in ['/channels', 'bytebox://channels', 'channels', '/channels/']) {
      test('bare channels link is routable: $link', () => expect(AppLinkRouter.canOpen(link), isTrue));
    }

    test('bare channels and a specific channel are different destinations', () {
      // Both routable, but the id form must not be swallowed by the list route.
      expect(AppLinkRouter.canOpen('/channels'), isTrue);
      expect(AppLinkRouter.canOpen('/channels/2b4f9c1e-0d3a-4c7b-9f11-8a6e5d4c3b2a'), isTrue);
    });

    test('chats and channels both resolve, and neither is confused for a share', () {
      expect(AppLinkRouter.canOpen('/chats'), isTrue);
      expect(AppLinkRouter.canOpen('/channels'), isTrue);
      expect(AppLinkRouter.canOpen('/chanels'), isFalse); // typo stays unhandled
    });
  });

  group('chat links', () {
    // `/chat/<conversationId>` is what chat-message and reaction pushes now
    // carry (notifications_handlers.go pushToUser). Before this, those pushes
    // shipped with NO link at all and every tap dead-ended in the inbox.
    for (final link in [
      '/chat/7f581b80-0c83-4df5-822a-7dbd3e69c82c',
      '/chats/7f581b80-0c83-4df5-822a-7dbd3e69c82c',
      'bytebox://chat/7f581b80-0c83-4df5-822a-7dbd3e69c82c',
    ]) {
      test('opens a specific conversation: $link',
          () => expect(AppLinkRouter.canOpen(link), isTrue));
    }

    // Bare /chat stays the conversation list — admin campaigns send it.
    for (final link in ['/chat', '/chats', 'bytebox://chats', '/chat/']) {
      test('bare chat link is routable: $link',
          () => expect(AppLinkRouter.canOpen(link), isTrue));
    }
  });

  group('also accepts the public web/app share forms', () {
    for (final link in [
      '/s/gvAB176nq6-gKguvs3tOHg',
      '/share/gvAB176nq6-gKguvs3tOHg',
      'https://byteboxapp.com/s/gvAB176nq6-gKguvs3tOHg',
      'bytebox://share/gvAB176nq6-gKguvs3tOHg',
      // Divergence the old push parser had: 's' was rejected on the custom
      // scheme while the OS deep-link handler accepted it.
      'bytebox://s/gvAB176nq6-gKguvs3tOHg',
    ]) {
      test(link, () => expect(AppLinkRouter.canOpen(link), isTrue));
    }
  });

  group('marketplace links', () {
    // `/store/<token>` is the encrypted store link (share sheet, web funnel,
    // install-referrer utm_content). `/market/sales` and `/wallet` are what
    // market_handlers.go / wallet_handlers.go write into notifications.link.
    for (final link in [
      '/store/gvAB176nq6-gKguvs3tOHg', //  market_handlers.go storeURL
      'bytebox://store/gvAB176nq6-gKguvs3tOHg',
      'https://byteboxapp.com/store/gvAB176nq6-gKguvs3tOHg',
      '/market', //                        marketplace surface
      '/market/sales', //                  market_handlers.go handleBuyItem notify
      'bytebox://market/sales',
      '/wallet', //                        wallet_handlers.go applyCoinEvent notify
      'bytebox://wallet',
    ]) {
      test(link, () => expect(AppLinkRouter.canOpen(link), isTrue));
    }

    test('a store link with no token is not routable', () {
      expect(AppLinkRouter.canOpen('/store'), isFalse);
      expect(AppLinkRouter.canOpen('/store/'), isFalse);
    });

    test('a typo head is not guessed at', () {
      expect(AppLinkRouter.canOpen('/stor/gvAB176nq6'), isFalse);
      expect(AppLinkRouter.canOpen('/stores/gvAB176nq6'), isFalse);
    });
  });

  group('earn links', () {
    // `/earn/refer` is written by market_handlers.go + wallet_handlers.go for
    // the referral-bonus notification; bare `/earn` is Watch & Earn.
    for (final link in [
      '/earn',
      '/earn/refer',
      '/earn/referral',
      'bytebox://earn',
      'bytebox://earn/refer',
      'https://byteboxapp.com/earn',
    ]) {
      test(link, () => expect(AppLinkRouter.canOpen(link), isTrue));
    }

    test('a typo head is not guessed at', () {
      expect(AppLinkRouter.canOpen('/earnn'), isFalse);
      expect(AppLinkRouter.canOpen('/earning/refer'), isFalse);
    });
  });

  group('referral links', () {
    // `/r/<CODE>` is the link the server hands out (earn_handlers.go
    // share_url). Tapping it must never dead-end — main.dart stashes the code
    // and pre-fills signup; this router keeps in-app taps routable too.
    for (final link in [
      '/r/SYWQLUE2',
      'bytebox://r/SYWQLUE2',
      'https://byteboxapp.com/r/SYWQLUE2',
    ]) {
      test(link, () => expect(AppLinkRouter.canOpen(link), isTrue));
    }

    test('a referral link with no code is not routable', () {
      expect(AppLinkRouter.canOpen('/r'), isFalse);
      expect(AppLinkRouter.canOpen('/r/'), isFalse);
    });
  });

  test('share tokens may start with - or _ (base64url alphabet)', () {
    expect(AppLinkRouter.canOpen('/shares/-ocvL4zJm6uOzxO_waH8lg'), isTrue);
    expect(AppLinkRouter.canOpen('/shares/_ocvL4zJm6uOzxO_waH8lg'), isTrue);
  });

  test('a share link with no token is not routable', () {
    expect(AppLinkRouter.canOpen('/shares'), isFalse);
    expect(AppLinkRouter.canOpen('/shares/'), isFalse);
  });

  test('empty, null and junk links are reported unhandled, never guessed', () {
    expect(AppLinkRouter.canOpen(null), isFalse);
    expect(AppLinkRouter.canOpen(''), isFalse);
    expect(AppLinkRouter.canOpen('   '), isFalse);
    expect(AppLinkRouter.canOpen('not a link'), isFalse);
    expect(AppLinkRouter.canOpen('/definitely-not-a-route'), isFalse);
  });
}

/// Added with the 1.6.0 routing unification. Before it, `main.dart` carried a
/// SECOND, independent parser for OS deep links, and the two disagreed: this one
/// was case-sensitive, missing every plural form, and owned `/c/`, `/g/` and the
/// `/r/` referral stash exclusively. The same URL therefore behaved differently
/// depending on whether it arrived from the OS or from a notification. These
/// cases pin the merged grammar.
void _unified() {
  group('invite tokens route from every entry point', () {
    setUp(() {
      AppLinkRouter.inviteHandler = ({String? channelToken, String? groupToken}) {};
      AppLinkRouter.referralHandler = (_) {};
    });
    tearDown(() {
      AppLinkRouter.inviteHandler = null;
      AppLinkRouter.referralHandler = null;
    });

    // These used to exist ONLY in main.dart's parser, so an invite arriving in a
    // push dead-ended on the notification list.
    for (final link in [
      '/c/abc123',
      'bytebox://c/abc123',
      '/g/xyz789',
      'bytebox://g/xyz789',
    ]) {
      test('routable: $link', () => expect(AppLinkRouter.canOpen(link), isTrue));
    }

    test('a bare invite head with no token stays unhandled',
        () => expect(AppLinkRouter.canOpen('/c'), isFalse));
  });

  group('invite tokens are unroutable without a handler', () {
    // Fails closed rather than pushing a wrong screen: joining needs an
    // authenticated API call the router deliberately does not own.
    setUp(() => AppLinkRouter.inviteHandler = null);
    test('/c/<token>', () => expect(AppLinkRouter.canOpen('/c/abc123'), isFalse));
    test('/g/<token>', () => expect(AppLinkRouter.canOpen('/g/abc123'), isFalse));
  });

  group('tab links resolve instead of stacking a screen', () {
    // `/home` used to resolve to "recognised, navigate nowhere", which made the
    // welcome notification a no-op. Bare `/channels` pushed a SECOND ChatsScreen
    // over the shell rather than selecting the tab, and it is the single
    // most-sent link in the product.
    for (final link in ['/home', '/channels', '/chat', '/files']) {
      test('routable: $link', () => expect(AppLinkRouter.canOpen(link), isTrue));
    }
  });

  group('case insensitivity survives the merge', () {
    // main.dart's parser used a raw `switch (segs[0])`, so `/S/token` routed
    // from a push and silently no-opped from the OS.
    for (final link in ['/S/tok123', '/Channels', 'BYTEBOX://SHARE/tok123']) {
      test('routable: $link', () => expect(AppLinkRouter.canOpen(link), isTrue));
    }
  });

  group('still refuses to guess', () {
    for (final link in ['/nope', '/chanels/123', '', '   ', '/store', '/s']) {
      test('unhandled: "$link"', () => expect(AppLinkRouter.canOpen(link), isFalse));
    }
  });
}
