import 'dart:async';
import 'dart:io' show File, Platform;

import 'package:android_play_install_referrer/android_play_install_referrer.dart';
import 'package:app_links/app_links.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path_provider/path_provider.dart';

import 'ads/ads_manager.dart';
import 'app/app_shell.dart';
import 'app/nav_state.dart';
import 'core/analytics.dart';
import 'core/api_client.dart';
import 'core/link_router.dart';
import 'core/models.dart';
import 'core/pending_referral.dart';
import 'core/session.dart';
import 'features/auth/auth_screen.dart';
import 'features/auth/choose_username_screen.dart';
import 'features/auth/email_verify_screen.dart';
import 'features/auth/msg91_service.dart';
import 'features/backup/backup_screen.dart';
import 'features/billing/purchases_service.dart';
import 'features/chat/channel_view_screen.dart';
import 'features/chat/chat_thread_screen.dart';
import 'features/chat/realtime.dart';
import 'features/consent/consent_screen.dart';
import 'features/onboarding/onboarding_screen.dart';
import 'features/market/coins_service.dart';
import 'features/market/refer_earn_screen.dart';
import 'features/update/update_provider.dart';
import 'features/update/update_required_screen.dart';
import 'theme/app_theme.dart';
import 'theme/theme_controller.dart';
import 'theme/tokens.dart';
import 'theme/typography.dart';
import 'widgets/aurora_background.dart';

final navigatorKey = GlobalKey<NavigatorState>();

/// Session-start is logged once per process, not once per theme rebuild.
bool _sessionLogged = false;

/// Handles FCM messages delivered while the app is backgrounded or terminated.
/// Runs in its own isolate, so it must be a top-level entry point.
@pragma('vm:entry-point')
Future<void> _fcmBackgroundHandler(RemoteMessage m) async {}

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  // MSG91 hosted OTP widget — initialise before the phone sign-in can send.
  Msg91Service.init();
  // FCM is Android-only for now. iOS push is pending the APNs key + GoogleService
  // bundling; calling Firebase.initializeApp on iOS without it crashes at launch.
  if (!Platform.isIOS) {
    await Firebase.initializeApp();
    FirebaseMessaging.onBackgroundMessage(_fcmBackgroundHandler);
  }
  // Google AdMob — init + preload interstitial/rewarded/app-open. Fire-and-forget;
  // each widget/manager waits for its own load.
  unawaited(AdsManager.instance.init());
  runApp(const ProviderScope(child: ByteBoxApp()));
}

class ByteBoxApp extends ConsumerStatefulWidget {
  const ByteBoxApp({super.key});

  @override
  ConsumerState<ByteBoxApp> createState() => _ByteBoxAppState();
}

class _ByteBoxAppState extends ConsumerState<ByteBoxApp> {
  final _appLinks = AppLinks();
  StreamSubscription<Uri>? _sub;
  AppLifecycleListener? _lifecycle;
  DateTime? _pausedAt;

  @override
  void initState() {
    super.initState();
    // The router owns the grammar; these two behaviours need an authenticated
    // API call or the signup form, so it delegates back here. Set BEFORE
    // _initDeepLinks so a launch link can't arrive with the hooks still null.
    AppLinkRouter.inviteHandler =
        ({String? channelToken, String? groupToken}) =>
            _joinAndOpen(channelToken: channelToken, groupToken: groupToken);
    AppLinkRouter.referralHandler = _applyReferralLink;
    _initDeepLinks();
    // App-open ad: show when the user returns after being away for a bit (the
    // canonical "app open" moment). Not on cold start — that would interrupt the
    // splash/onboarding/auth flow.
    _lifecycle = AppLifecycleListener(
      onStateChange: (state) {
        if (state == AppLifecycleState.resumed) {
          final paused = _pausedAt;
          final session = ref.read(sessionProvider);
          if (paused != null) {
            // A bootstrap that failed offline gets retried the moment the user
            // comes back — the most likely "connection is back" signal we get.
            if (session.bootstrapFailed) {
              unawaited(ref.read(sessionProvider.notifier).retryBootstrap());
            }
            // Deliver anything paid for while we were backgrounded (a UPI
            // mandate settling is exactly this shape). Cheap when idle: both
            // early-return on a single secure-storage read with no markers.
            unawaited(
                ref.read(purchasesServiceProvider).reconcilePendingPurchase());
            unawaited(ref.read(coinsServiceProvider).reconcilePending());
          }
          if (paused != null && DateTime.now().difference(paused) > const Duration(seconds: 30)) {
            // Never on top of auth/onboarding (user == null) and never for a
            // paying subscriber: this listener is armed from process start,
            // BEFORE HomeShell syncs AdsManager.premium, so the flag alone
            // can't be trusted this early.
            final u = session.user;
            // purchaseInFlight covers the resume that follows the Play sheet:
            // the purchase may have just succeeded, but the session still says
            // free for another beat, and an ad on top of a fresh purchase is
            // the worst possible welcome to Premium.
            if (u != null &&
                !u.isPremium &&
                !ref.read(purchasesServiceProvider).purchaseInFlight) {
              AdsManager.instance.showAppOpenIfAvailable();
            }
          }
          _pausedAt = null;
        } else if (state == AppLifecycleState.paused || state == AppLifecycleState.hidden) {
          _pausedAt ??= DateTime.now();
        }
      },
    );
  }

  Future<void> _initDeepLinks() async {
    _sub = _appLinks.uriLinkStream.listen(_handleUri, onError: (_) {});
    var handledInitial = false;
    try {
      final initial = await _appLinks.getInitialLink();
      if (initial != null) {
        _handleUri(initial);
        handledInitial = true;
      }
    } catch (_) {/* no initial link */}
    // A real launch link always wins over the install referrer.
    if (!handledInitial) unawaited(_checkInstallReferrer());
  }

  /// First-run deferred deep link. The website tags its Play Store hand-off with
  /// `referrer=utm_source=bytebox_web&…&utm_content=<share|c|g>/<token>`, so a
  /// user who installed ByteBox from a share or invite link lands on that content
  /// instead of an empty home. Checked exactly once (marker file) — Play keeps
  /// the referrer for 90 days and it must not re-fire on later launches.
  Future<void> _checkInstallReferrer() async {
    if (!Platform.isAndroid) return;
    try {
      final marker = File('${(await getApplicationSupportDirectory()).path}/install_referrer_done');
      if (marker.existsSync()) return;
      marker.createSync(recursive: true); // mark before routing — never re-fire
      final details = await AndroidPlayInstallReferrer.installReferrer;
      final params = Uri.splitQueryString(details.installReferrer ?? '');
      if (params['utm_source'] != 'bytebox_web') return; // organic install
      final path = params['utm_content'] ?? '';
      if (path.isEmpty) return;
      AppLinkRouter.open('bytebox://$path', source: 'referrer');
    } catch (_) {/* referrer API unavailable (old Play / sideload) — nothing to resume */}
  }

  /// Routes an OS deep link (custom `bytebox://` scheme or a verified https App
  /// Link on byteboxapp.com) through [AppLinkRouter] — the SAME parser the FCM
  /// tap handler and the in-app inbox use.
  ///
  /// This used to be a second, independent parser, and the two drifted badly:
  /// this one was case-SENSITIVE, was missing every plural form the server
  /// actually writes (`/shares`, `/chats`, `/channels`), knew nothing about
  /// `/account`, `/shared`, `/requests`, `/contacts`, `/wallet` or `/market`,
  /// and owned `/c/`, `/g/` and the `/r/` referral stash exclusively — so the
  /// identical URL behaved differently depending on whether it arrived from the
  /// OS or from a notification. The invite and referral behaviours now live
  /// behind hooks the router calls, so there is one grammar with one meaning.
  void _handleUri(Uri uri) => AppLinkRouter.open(uri.toString(), source: 'os');

  /// Handles `byteboxapp.com/r/<CODE>` (and the deferred install-referrer
  /// replay of it).
  ///
  /// Signed out: stash the code so the signup form arrives pre-filled — the
  /// friend gets their welcome coins without ever typing anything. Signed in:
  /// a code can only be applied at registration, so say so plainly instead of
  /// silently doing nothing, and show them their OWN invite screen.
  void _applyReferralLink(String rawCode) => _applyReferralLinkRetrying(rawCode);

  void _applyReferralLinkRetrying(String rawCode, [int attempt = 0]) {
    final code = PendingReferral.normalize(rawCode);
    if (code.isEmpty) return;
    final ctx = navigatorKey.currentContext;
    if (ctx == null) {
      // Cold start: the link can land before the first frame.
      if (attempt < 10) {
        WidgetsBinding.instance
            .addPostFrameCallback((_) => _applyReferralLinkRetrying(rawCode, attempt + 1));
      }
      return;
    }
    final container = ProviderScope.containerOf(ctx, listen: false);
    unawaited(container.read(pendingReferralProvider).save(code));
    if (container.read(sessionProvider).user == null) {
      return; // RootGate → auth screen picks the code up and pre-fills it
    }
    _push((_) => const ReferEarnScreen());
    ScaffoldMessenger.maybeOf(ctx)?.showSnackBar(const SnackBar(
      behavior: SnackBarBehavior.floating,
      content: Text('Invite codes apply to new accounts — here is your own code to share.'),
    ));
  }

  /// Pushes a route, retrying across frames until the Navigator mounts (a
  /// cold-start link can arrive before the first frame).
  void _push(WidgetBuilder builder, [int attempt = 0]) {
    final nav = navigatorKey.currentState;
    if (nav == null) {
      if (attempt < 10) {
        WidgetsBinding.instance.addPostFrameCallback((_) => _push(builder, attempt + 1));
      }
      return;
    }
    nav.push(MaterialPageRoute(builder: builder));
  }

  /// Joins a channel or group by invite token, then opens it. Waits for the app
  /// to finish mounting (and the user to be signed in) before calling the API.
  void _joinAndOpen({String? channelToken, String? groupToken, int attempt = 0}) {
    final ctx = navigatorKey.currentContext;
    final nav = navigatorKey.currentState;
    if (ctx == null || nav == null) {
      if (attempt < 15) {
        WidgetsBinding.instance.addPostFrameCallback(
            (_) => _joinAndOpen(channelToken: channelToken, groupToken: groupToken, attempt: attempt + 1));
      }
      return;
    }
    final container = ProviderScope.containerOf(ctx, listen: false);
    final messenger = ScaffoldMessenger.maybeOf(ctx);
    final api = container.read(apiClientProvider);
    () async {
      try {
        if (channelToken != null) {
          final result = await api.joinChannelByToken(channelToken);
          container.invalidate(conversationsProvider);
          if (result.pending) {
            // Approval-gated private channel: the request is queued for the
            // admin. Don't try to open the channel — the joiner isn't a member
            // yet (that path used to 404 as "channel not found").
            messenger?.showSnackBar(const SnackBar(
              content: Text('Request sent — the channel admin will review it')));
          } else if (result.channel != null) {
            nav.push(MaterialPageRoute(builder: (_) => ChannelViewScreen(channelId: result.channel!.id)));
          }
        } else if (groupToken != null) {
          final convId = await api.joinGroupByToken(groupToken);
          final convs = await api.listConversations();
          container.invalidate(conversationsProvider);
          Conversation? conv;
          for (final c in convs) {
            if (c.id == convId) {
              conv = c;
              break;
            }
          }
          if (conv != null) {
            nav.push(MaterialPageRoute(builder: (_) => ChatThreadScreen(conversation: conv!)));
          } else {
            messenger?.showSnackBar(const SnackBar(content: Text('Joined the group — find it in Chats')));
          }
        }
      } catch (_) {
        messenger?.showSnackBar(SnackBar(
          content: Text(channelToken != null ? 'Could not open this channel link' : 'Could not open this group link'),
        ));
      }
    }();
  }

  @override
  void dispose() {
    _sub?.cancel();
    _lifecycle?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    // Watching the Light/Dark choice here rebuilds the theme (and the tree under
    // `home`) the moment it flips. The design tokens read AppBrightness directly,
    // so the rebuild is what repaints them — see theme_controller.dart.
    return Consumer(
      builder: (context, ref, _) {
        ref.watch(themeControllerProvider);
        // Hand the container and the analytics sink to the code that has no Ref:
        // the static link router (tab selection), the AdMob singleton, and the
        // FCM handlers, which can fire before any widget exists. Telemetry
        // buffers until this runs, so a cold-start deep link is not the event
        // that gets dropped.
        appContainer ??= ProviderScope.containerOf(context, listen: false);
        Telemetry.bind(ref.read(analyticsProvider));
        if (!_sessionLogged) {
          _sessionLogged = true;
          Telemetry.sessionStart(cold: true);
        }
        return MaterialApp(
          title: 'ByteBox',
          debugShowCheckedModeBanner: false,
          navigatorKey: navigatorKey,
          theme: buildAuroraTheme(),
          home: const RootGate(),
        );
      },
    );
  }
}

const _kOnboardSeen = 'onboarding.seen';
const _kConsentAccepted = 'consent.accepted';

/// Set when a pre-existing account chose to keep its auto-assigned @handle for
/// now, so the "pick a username" prompt asks once instead of on every launch.
const _kUsernamePromptSkipped = 'username.prompt.skipped';

class RootGate extends ConsumerStatefulWidget {
  const RootGate({super.key});

  @override
  ConsumerState<RootGate> createState() => _RootGateState();
}

class _RootGateState extends ConsumerState<RootGate> {
  bool? _onboarded;
  bool? _consented;
  bool? _usernameSkipped;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final ss = ref.read(secureStorageProvider);
    final ob = await ss.read(key: _kOnboardSeen);
    final co = await ss.read(key: _kConsentAccepted);
    final un = await ss.read(key: _kUsernamePromptSkipped);
    if (mounted) {
      setState(() {
        _onboarded = ob == 'true';
        _consented = co == 'true';
        _usernameSkipped = un == 'true';
      });
    }
  }

  Future<void> _finishOnboarding() async {
    await ref.read(secureStorageProvider).write(key: _kOnboardSeen, value: 'true');
    if (mounted) setState(() => _onboarded = true);
  }

  Future<void> _finishConsent() async {
    await ref.read(secureStorageProvider).write(key: _kConsentAccepted, value: 'true');
    if (mounted) setState(() => _consented = true);
  }

  Future<void> _skipUsernamePrompt() async {
    await ref.read(secureStorageProvider).write(key: _kUsernamePromptSkipped, value: 'true');
    if (mounted) setState(() => _usernameSkipped = true);
  }

  @override
  Widget build(BuildContext context) {
    const dbg = 0; // DEBUG verify switch: 1=onboard 2=consent 3=auth 4=backup
    // ignore: dead_code
    if (dbg == 1) return OnboardingScreen(onDone: () {});
    // ignore: dead_code
    if (dbg == 2) return ConsentScreen(onAccept: () {});
    // ignore: dead_code
    if (dbg == 3) return const AuthScreen();
    // ignore: dead_code
    if (dbg == 4) return const BackupScreen();

    // Repaint the whole signed-in tree when Light/Dark flips. The tokens are read
    // statically, so a plain rebuild isn't enough — const tab widgets (e.g.
    // `const AccountScreen()`) are skipped and would keep their old colours. Keying
    // the shell on the brightness discards that subtree and rebuilds it fresh.
    final dark = ref.watch(themeControllerProvider);
    final session = ref.watch(sessionProvider);
    if (session.bootstrapping || _onboarded == null || _consented == null || _usernameSkipped == null) {
      return const _Splash();
    }
    // Force-update gate: only interposes once the server affirmatively says this
    // build is too old. Loading/errored checks fall through (fail-open), so a
    // flaky version check never blocks boot.
    final update = ref.watch(updateGateProvider).asData?.value;
    if (update != null && update.force) {
      // Honour a skippable gate: if the admin allows skipping and the user tapped
      // "Later" this session, fall through to the normal flow.
      final skipped = update.skippable && ref.watch(forceUpdateSkippedProvider);
      if (!skipped) {
        return UpdateRequiredScreen(
          storeUrl: update.storeUrl,
          message: update.message,
          skippable: update.skippable,
          onSkip: update.skippable
              ? () => ref.read(forceUpdateSkippedProvider.notifier).skip()
              : null,
        );
      }
    }
    if (!_onboarded!) {
      return OnboardingScreen(onDone: _finishOnboarding);
    }
    if (!_consented!) {
      return ConsentScreen(onAccept: _finishConsent);
    }
    // Tokens exist but the restore call failed offline — this user IS signed
    // in, just unreachable. AuthScreen here reads as "my account is gone" (and
    // for a subscriber, "my Premium is gone"); show a retry instead. Resume
    // also auto-retries via the lifecycle hook in ByteBoxApp.
    if (!session.signedIn && session.bootstrapFailed) {
      return _OfflineGate(
          onRetry: () => ref.read(sessionProvider.notifier).retryBootstrap());
    }
    if (!session.signedIn) {
      return const AuthScreen();
    }
    // Email signups must confirm a 6-digit code before reaching the app. Phone
    // signups (no email) and already-verified accounts pass straight through.
    final u = session.user!;
    if ((u.email?.isNotEmpty ?? false) && !u.emailVerified) {
      return const EmailVerifyScreen();
    }
    // Accounts still on an auto-assigned @handle pick a real name + username
    // before the app. `username_is_auto` is the gate (every account has a
    // handle after the backfill, so a null check could never fire); a
    // pre-existing account can postpone once, which is what the skip flag
    // records. Saving refreshes the session user, which re-runs this build.
    if (u.usernameIsAuto && !_usernameSkipped!) {
      return ChooseUsernameScreen(onSkip: _skipUsernamePrompt);
    }
    return HomeShell(key: ValueKey(dark));
  }
}

/// "Signed in, can't reach the server" — shown instead of AuthScreen when the
/// cold-start restore failed for a non-auth reason (offline, timeout). The
/// retry re-runs the bootstrap; app resume auto-retries too.
class _OfflineGate extends StatelessWidget {
  final VoidCallback onRetry;
  const _OfflineGate({required this.onRetry});

  @override
  Widget build(BuildContext context) {
    return AuroraBackground(
      child: Scaffold(
        backgroundColor: Colors.transparent,
        body: Center(
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 40),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(Icons.cloud_off_rounded, size: 56, color: AppColors.textSecondary),
                const SizedBox(height: 18),
                Text("Can't reach ByteBox", style: AppText.h2()),
                const SizedBox(height: 8),
                Text(
                  'Check your connection. Your account and files are safe — this screen retries on its own when you come back.',
                  textAlign: TextAlign.center,
                  style: AppText.body(color: AppColors.textSecondary),
                ),
                const SizedBox(height: 22),
                FilledButton.icon(
                  style: FilledButton.styleFrom(
                    backgroundColor: AppColors.primary,
                    padding: const EdgeInsets.symmetric(horizontal: 26, vertical: 13),
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.button)),
                  ),
                  onPressed: onRetry,
                  icon: const Icon(Icons.refresh_rounded, size: 18, color: Colors.white),
                  label: Text('Try again',
                      style: AppText.body(color: Colors.white).copyWith(fontWeight: FontWeight.w700)),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _Splash extends StatelessWidget {
  const _Splash();

  @override
  Widget build(BuildContext context) {
    return AuroraBackground(
      child: Scaffold(
        backgroundColor: Colors.transparent,
        body: Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                width: 64,
                height: 64,
                decoration: BoxDecoration(
                  borderRadius: BorderRadius.circular(18),
                  gradient: AppGradients.fab,
                  boxShadow: [auroraGlow(AppColors.accentCyan, opacity: 0.4, blur: 26)],
                ),
                child: const Icon(Icons.inventory_2_rounded, color: AppColors.textOnAccent, size: 34),
              ),
              const SizedBox(height: 18),
              Text('ByteBox', style: AppText.h2()),
            ],
          ),
        ),
      ),
    );
  }
}
