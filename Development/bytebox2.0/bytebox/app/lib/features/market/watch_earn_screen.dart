import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/buttons.dart';
import '../../widgets/glass.dart';
import 'earn_ads_service.dart';
import 'market_providers.dart';
import 'market_widgets.dart';
import 'wallet_screen.dart';

/// Watch & Earn — the flagship free-coins surface.
///
/// The whole screen is built around one question the user asks constantly:
/// "how many more can I watch, and what do I get for the next one?" So the
/// hero is a progress ring around the day's cap with the NEXT reward in the
/// middle, milestones are visible as a track of chests rather than buried in
/// copy, and the streak is a row of days you can see yourself extending.
///
/// Coins are credited only by Google's signed SSV callback — the button waits
/// for the server, then celebrates with the REAL number that landed.
class WatchEarnScreen extends ConsumerStatefulWidget {
  const WatchEarnScreen({super.key});

  @override
  ConsumerState<WatchEarnScreen> createState() => _WatchEarnScreenState();
}

class _WatchEarnScreenState extends ConsumerState<WatchEarnScreen>
    with SingleTickerProviderStateMixin {
  bool _watching = false;
  int? _justEarned;
  late final AnimationController _burst = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 1400),
  );

  @override
  void initState() {
    super.initState();
    // Warm an ad immediately: the first tap should not wait on a network load.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) ref.read(earnAdsServiceProvider).preload();
    });
  }

  @override
  void dispose() {
    _burst.dispose();
    super.dispose();
  }

  Future<void> _watch(EarnStatus st) async {
    if (_watching || st.capReached) return;
    final messenger = ScaffoldMessenger.of(context);
    setState(() {
      _watching = true;
      _justEarned = null;
    });
    final result = await ref.read(earnAdsServiceProvider).watchOne(
      onCoins: (coins) {
        if (!mounted) return;
        setState(() => _justEarned = coins);
        _burst.forward(from: 0);
      },
    );
    if (!mounted) return;
    setState(() => _watching = false);
    invalidateMarket(ref);

    switch (result) {
      case EarnAdResult.credited:
        break; // the burst already celebrated it
      case EarnAdResult.pending:
        messenger.showSnackBar(SnackBar(
          behavior: SnackBarBehavior.floating,
          backgroundColor: kCoinGoldDeep,
          content: Text('Reward on its way — your coins land in a moment.',
              style: AppText.body(color: Colors.white)),
        ));
      case EarnAdResult.dismissed:
        messenger.showSnackBar(SnackBar(
          behavior: SnackBarBehavior.floating,
          content: Text('Watch the full video to earn coins.',
              style: AppText.body(color: Colors.white)),
        ));
      case EarnAdResult.unavailable:
        messenger.showSnackBar(SnackBar(
          behavior: SnackBarBehavior.floating,
          content: Text('No video available right now. Try again shortly.',
              style: AppText.body(color: Colors.white)),
        ));
    }
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(earnStatusProvider);
    return AuroraScaffold(
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        elevation: 0,
        leading: BackButton(color: AppColors.textPrimary),
        title: Text('Watch & Earn', style: AppText.title()),
        actions: [
          IconButton(
            tooltip: 'Wallet',
            onPressed: () => Navigator.of(context).push(
              MaterialPageRoute(builder: (_) => const WalletScreen()),
            ),
            icon: Icon(Icons.account_balance_wallet_rounded, color: AppColors.textSecondary),
          ),
        ],
      ),
      body: async.when(
        data: _body,
        loading: () => const Center(child: CircularProgressIndicator(strokeWidth: 2.4)),
        error: (e, _) => Center(
          child: Padding(
            padding: const EdgeInsets.all(28),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(apiErrorMessage(e),
                    textAlign: TextAlign.center,
                    style: AppText.body(color: AppColors.textSecondary)),
                TextButton(
                  onPressed: () => ref.invalidate(earnStatusProvider),
                  child: Text('Retry', style: AppText.body(color: AppColors.primary)),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _body(EarnStatus st) {
    if (!st.enabled) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(28),
          child: MarketEmpty(
            icon: Icons.ondemand_video_rounded,
            title: 'Coming soon',
            subtitle: 'Earning coins by watching videos is not switched on yet. Check back shortly.',
          ),
        ),
      );
    }
    return RefreshIndicator(
      onRefresh: () async => ref.invalidate(earnStatusProvider),
      color: AppColors.primary,
      child: ListView(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 40),
        children: [
          _hero(st).animate().fadeIn(duration: AppDur.entrance),
          const SizedBox(height: 18),
          _cta(st)
              .animate()
              .fadeIn(duration: AppDur.entrance, delay: 60.ms)
              .slideY(begin: 0.05, curve: Curves.easeOutCubic),
          const SizedBox(height: 22),
          const SectionEyebrow('YOUR EARNING POTENTIAL'),
          _potential(st)
              .animate()
              .fadeIn(duration: AppDur.entrance, delay: 80.ms)
              .slideY(begin: 0.05, curve: Curves.easeOutCubic),
          const SizedBox(height: 22),
          const SectionEyebrow('MILESTONE CHESTS'),
          _milestones(st)
              .animate()
              .fadeIn(duration: AppDur.entrance, delay: 100.ms)
              .slideY(begin: 0.05, curve: Curves.easeOutCubic),
          const SizedBox(height: 22),
          const SectionEyebrow('DAILY STREAK'),
          _streak(st)
              .animate()
              .fadeIn(duration: AppDur.entrance, delay: 140.ms)
              .slideY(begin: 0.05, curve: Curves.easeOutCubic),
          const SizedBox(height: 22),
          _stats(st)
              .animate()
              .fadeIn(duration: AppDur.entrance, delay: 180.ms)
              .slideY(begin: 0.05, curve: Curves.easeOutCubic),
          const SizedBox(height: 16),
          Text(
            'Coins earned here can be spent in any ByteBox store. '
            'Rewards are confirmed by Google after each video.',
            textAlign: TextAlign.center,
            style: AppText.caption(color: AppColors.textTertiary),
          ),
        ],
      ),
    );
  }

  /// The hero: a cap ring you fill through the day, the next reward in the
  /// middle, and a coin burst when one lands.
  Widget _hero(EarnStatus st) {
    final progress = st.dailyCap == 0 ? 0.0 : st.watchedToday / st.dailyCap;
    return Container(
      padding: const EdgeInsets.fromLTRB(20, 24, 20, 20),
      decoration: BoxDecoration(
        gradient: AppGradients.aurora,
        borderRadius: BorderRadius.circular(AppRadii.card),
        boxShadow: [auroraGlow(AppColors.primary, opacity: 0.3)],
      ),
      child: Column(
        children: [
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
            decoration: BoxDecoration(
              color: Colors.white.withValues(alpha: 0.18),
              borderRadius: BorderRadius.circular(999),
            ),
            child: Text('TODAY',
                style: AppText.overline(color: Colors.white).copyWith(letterSpacing: 1.6)),
          ),
          const SizedBox(height: 18),
          SizedBox(
            width: 190,
            height: 190,
            child: Stack(
              alignment: Alignment.center,
              children: [
                // The ring: watched / cap.
                TweenAnimationBuilder<double>(
                  tween: Tween(begin: 0, end: progress.clamp(0.0, 1.0)),
                  duration: AppDur.ringFill,
                  curve: Curves.easeOutCubic,
                  builder: (_, v, _) => CustomPaint(
                    size: const Size(190, 190),
                    painter: _CapRingPainter(progress: v),
                  ),
                ),
                Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    if (st.capReached) ...[
                      const Icon(Icons.check_circle_rounded, color: Colors.white, size: 34),
                      const SizedBox(height: 6),
                      Text('All done!',
                          style: AppText.h2(color: Colors.white).copyWith(fontWeight: FontWeight.w800)),
                      Text('Back tomorrow',
                          style: AppText.caption(color: Colors.white.withValues(alpha: 0.85))),
                    ] else ...[
                      Text('NEXT VIDEO',
                          style: AppText.overline(color: Colors.white.withValues(alpha: 0.8))),
                      const SizedBox(height: 4),
                      Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          const CoinIcon(size: 26),
                          const SizedBox(width: 8),
                          Text('+${st.nextReward}',
                              style: AppText.number(40, weight: FontWeight.w800, color: Colors.white)),
                        ],
                      ),
                      const SizedBox(height: 2),
                      Text('${st.watchedToday} of ${st.dailyCap} watched',
                          style: AppText.caption(color: Colors.white.withValues(alpha: 0.85))),
                    ],
                  ],
                ),
                // Coin burst on a fresh credit.
                if (_justEarned != null)
                  IgnorePointer(
                    child: AnimatedBuilder(
                      animation: _burst,
                      builder: (_, _) => CustomPaint(
                        size: const Size(190, 190),
                        painter: _BurstPainter(t: _burst.value),
                      ),
                    ),
                  ),
              ],
            ),
          ),
          const SizedBox(height: 16),
          // Earned-today strip.
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
            decoration: BoxDecoration(
              color: Colors.white.withValues(alpha: 0.16),
              borderRadius: BorderRadius.circular(999),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                const CoinIcon(size: 18),
                const SizedBox(width: 8),
                Text('${st.coinsToday}',
                    style: AppText.number(18, weight: FontWeight.w800, color: Colors.white)),
                const SizedBox(width: 6),
                Text('earned today',
                    style: AppText.body(color: Colors.white.withValues(alpha: 0.9))),
              ],
            ),
          ),
          if (_justEarned != null) ...[
            const SizedBox(height: 10),
            Text('+$_justEarned coins just landed!',
                    style: AppText.body(color: Colors.white).copyWith(fontWeight: FontWeight.w800))
                .animate(key: ValueKey(_justEarned))
                .fadeIn(duration: 220.ms)
                .slideY(begin: 0.4, curve: Curves.easeOutBack),
          ],
        ],
      ),
    );
  }

  Widget _cta(EarnStatus st) {
    if (st.capReached) {
      return GlassCard(
        child: Row(
          children: [
            const AuroraIconTile(icon: Icons.schedule_rounded, size: 42, iconSize: 20),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text("Today's videos are done", style: AppText.title()),
                  Text(_resetLine(st), style: AppText.caption(color: AppColors.textTertiary)),
                ],
              ),
            ),
          ],
        ),
      );
    }
    final chestNext = st.adsToMilestone == 0;
    return Column(
      children: [
        GradientButton(
          label: _watching
              ? 'Loading video…'
              : (chestNext
                  ? 'Open chest · +${st.nextReward} coins'
                  : 'Watch & earn +${st.nextReward} coins'),
          icon: chestNext ? Icons.card_giftcard_rounded : Icons.play_circle_fill_rounded,
          loading: _watching,
          height: 56,
          onPressed: _watching ? null : () => _watch(st),
        ),
        const SizedBox(height: 8),
        Text('${st.remainingToday} left today · ${_resetLine(st)}',
            style: AppText.caption(color: AppColors.textTertiary)),
      ],
    );
  }

  String _resetLine(EarnStatus st) {
    final resets = st.dayResetsAt;
    if (resets == null) return 'resets daily';
    final left = resets.difference(DateTime.now());
    if (left.isNegative) return 'resets now';
    if (left.inHours >= 1) return 'resets in ${left.inHours}h';
    return 'resets in ${left.inMinutes}m';
  }

  /// "What's still on the table" — the number that makes one more video feel
  /// worth it. All three figures derive from the SERVER's knobs, so retuning
  /// rewards never leaves stale promises in the app.
  Widget _potential(EarnStatus st) {
    // Coins still claimable today: remaining base rewards + unopened chests.
    final chestsTotal = st.milestoneEvery > 0 ? st.dailyCap ~/ st.milestoneEvery : 0;
    final chestsOpened = st.milestoneEvery > 0 ? st.watchedToday ~/ st.milestoneEvery : 0;
    final leftToday = st.remainingToday * st.rewardPerAd +
        (chestsTotal - chestsOpened) * st.milestoneBonus;
    // A full day, from zero, without streak.
    final dayMax = st.dailyCap * st.rewardPerAd + chestsTotal * st.milestoneBonus;
    // A full week with the streak bonus riding along (day N pays +min(N-1,max)).
    var weekMax = 7 * dayMax;
    for (var day = 1; day < 7; day++) {
      weekMax += day.clamp(0, st.streakMaxBonus);
    }
    return GlassCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          IntrinsicHeight(
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                _potentialCell('Still today', leftToday, highlight: leftToday > 0),
                _potentialDivider(),
                _potentialCell('Per day, max', dayMax),
                _potentialDivider(),
                _potentialCell('Per week, max', weekMax),
              ],
            ),
          ),
          const SizedBox(height: 12),
          Container(
            width: double.infinity,
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
            decoration: BoxDecoration(
              color: kCoinGold.withValues(alpha: 0.09),
              borderRadius: BorderRadius.circular(10),
              border: Border.all(color: kCoinGold.withValues(alpha: 0.22)),
            ),
            child: Text.rich(
              TextSpan(
                style: AppText.caption(color: AppColors.textSecondary),
                children: [
                  const TextSpan(text: 'Watching daily is worth up to '),
                  TextSpan(
                    text: '${coinsToInr(weekMax)} in store credit',
                    style: AppText.tabular(AppText.caption(color: kCoinGoldDeep))
                        .copyWith(fontWeight: FontWeight.w800),
                  ),
                  const TextSpan(text: ' every week — streaks and chests included.'),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _potentialCell(String label, int coins, {bool highlight = false}) => Expanded(
        child: Column(
          children: [
            CoinChip(coins: coins, size: 17, color: highlight ? kCoinGoldDeep : null),
            const SizedBox(height: 3),
            Text(label,
                textAlign: TextAlign.center,
                style: AppText.caption(color: AppColors.textTertiary)),
          ],
        ),
      );

  Widget _potentialDivider() =>
      Container(width: 1, color: AppColors.divider, margin: const EdgeInsets.symmetric(horizontal: 8));

  /// The chest track: every Nth video of the day pays a bonus, drawn as a row
  /// you can watch yourself walking along.
  Widget _milestones(EarnStatus st) {
    if (st.milestoneEvery <= 0) {
      return GlassCard(
        child: Text('No chests today.', style: AppText.body(color: AppColors.textSecondary)),
      );
    }
    final chests = (st.dailyCap / st.milestoneEvery).floor();
    return GlassCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('Every ${st.milestoneEvery} videos pays +${st.milestoneBonus} bonus coins',
              style: AppText.body().copyWith(fontWeight: FontWeight.w600)),
          const SizedBox(height: 14),
          Row(
            children: [
              for (var i = 1; i <= chests; i++) ...[
                if (i > 1)
                  Expanded(
                    child: Container(
                      height: 3,
                      color: st.watchedToday >= (i - 1) * st.milestoneEvery
                          ? kCoinGold
                          : AppColors.divider,
                    ),
                  ),
                _chest(
                  index: i,
                  every: st.milestoneEvery,
                  unlocked: st.watchedToday >= i * st.milestoneEvery,
                  isNext: st.watchedToday < i * st.milestoneEvery &&
                      st.watchedToday >= (i - 1) * st.milestoneEvery,
                ),
              ],
            ],
          ),
          const SizedBox(height: 10),
          Text(
            st.adsToMilestone == 0
                ? 'Your next video opens a chest!'
                : '${st.adsToMilestone} more video${st.adsToMilestone == 1 ? '' : 's'} to the next chest',
            style: AppText.caption(
                color: st.adsToMilestone == 0 ? kCoinGoldDeep : AppColors.textTertiary),
          ),
        ],
      ),
    );
  }

  Widget _chest({required int index, required int every, required bool unlocked, required bool isNext}) {
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Container(
          width: 42,
          height: 42,
          decoration: BoxDecoration(
            shape: BoxShape.circle,
            gradient: unlocked ? kCoinGradient : null,
            color: unlocked ? null : AppColors.surfacePressed,
            border: Border.all(
              color: isNext ? kCoinGold : (unlocked ? Colors.transparent : AppColors.borderSubtle),
              width: isNext ? 2 : 1,
            ),
            boxShadow: unlocked
                ? [BoxShadow(color: kCoinGold.withValues(alpha: 0.35), blurRadius: 10, offset: const Offset(0, 3))]
                : null,
          ),
          child: Icon(
            unlocked ? Icons.card_giftcard_rounded : Icons.lock_rounded,
            size: 19,
            color: unlocked ? Colors.white : AppColors.textTertiary,
          ),
        ),
        const SizedBox(height: 4),
        Text('${index * every}',
            style: AppText.number(11,
                weight: FontWeight.w700,
                color: unlocked ? kCoinGoldDeep : AppColors.textTertiary)),
      ],
    );
  }

  /// Seven-day streak strip. The first video each day extends it and pays a
  /// bonus equal to the run length (capped).
  Widget _streak(EarnStatus st) {
    final days = 7;
    final lit = st.streakDays.clamp(0, days);
    return GlassCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(Icons.local_fire_department_rounded,
                  color: lit > 0 ? kCoinGoldDeep : AppColors.textTertiary, size: 22),
              const SizedBox(width: 8),
              Text('${st.streakDays}-day streak',
                  style: AppText.title().copyWith(fontWeight: FontWeight.w700)),
              const Spacer(),
              if (st.streakMaxBonus > 0)
                Text('up to +${st.streakMaxBonus}/day',
                    style: AppText.caption(color: AppColors.textTertiary)),
            ],
          ),
          const SizedBox(height: 12),
          Row(
            children: [
              for (var i = 0; i < days; i++) ...[
                if (i > 0) const SizedBox(width: 6),
                Expanded(
                  child: Container(
                    height: 34,
                    decoration: BoxDecoration(
                      gradient: i < lit ? kCoinGradient : null,
                      color: i < lit ? null : AppColors.surfacePressed,
                      borderRadius: BorderRadius.circular(9),
                      border: Border.all(
                        color: i < lit ? Colors.transparent : AppColors.borderSubtle,
                      ),
                    ),
                    alignment: Alignment.center,
                    child: Text('${i + 1}',
                        style: AppText.number(12,
                            weight: FontWeight.w700,
                            color: i < lit ? Colors.white : AppColors.textTertiary)),
                  ),
                ),
              ],
            ],
          ),
          const SizedBox(height: 10),
          Text(
            st.watchedToday > 0
                ? 'Streak secured for today. Come back tomorrow to keep it alive.'
                : "Watch one video today to keep your streak going.",
            style: AppText.caption(color: AppColors.textTertiary),
          ),
        ],
      ),
    );
  }

  Widget _stats(EarnStatus st) {
    final wallet = ref.watch(walletProvider).asData?.value;
    return IntrinsicHeight(
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Expanded(
            child: GlassCard(
              child: Column(
                children: [
                  Text('${st.adCoinsTotal}', style: AppText.number(22, weight: FontWeight.w800)),
                  const SizedBox(height: 2),
                  Text('Coins from videos',
                      textAlign: TextAlign.center,
                      style: AppText.caption(color: AppColors.textTertiary)),
                ],
              ),
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: GlassCard(
              onTap: () => Navigator.of(context).push(
                MaterialPageRoute(builder: (_) => const WalletScreen()),
              ),
              child: Column(
                children: [
                  CoinChip(coins: wallet?.spendableCoins ?? 0, size: 18),
                  const SizedBox(height: 2),
                  Text('Wallet balance',
                      textAlign: TextAlign.center,
                      style: AppText.caption(color: AppColors.textTertiary)),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// The cap ring: a soft track with a bright progress sweep and a glowing head.
class _CapRingPainter extends CustomPainter {
  final double progress;
  _CapRingPainter({required this.progress});

  @override
  void paint(Canvas canvas, Size size) {
    final center = Offset(size.width / 2, size.height / 2);
    final radius = size.width / 2 - 9;
    const start = -math.pi / 2;

    final track = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 12
      ..strokeCap = StrokeCap.round
      ..color = Colors.white.withValues(alpha: 0.22);
    canvas.drawCircle(center, radius, track);

    if (progress <= 0) return;
    final sweep = 2 * math.pi * progress;
    final arc = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 12
      ..strokeCap = StrokeCap.round
      ..shader = const LinearGradient(colors: [Color(0xFFFBBF24), Colors.white])
          .createShader(Rect.fromCircle(center: center, radius: radius));
    canvas.drawArc(Rect.fromCircle(center: center, radius: radius), start, sweep, false, arc);

    // Glowing head of the sweep.
    final head = Offset(
      center.dx + radius * math.cos(start + sweep),
      center.dy + radius * math.sin(start + sweep),
    );
    canvas.drawCircle(head, 9, Paint()..color = Colors.white.withValues(alpha: 0.35));
    canvas.drawCircle(head, 5.5, Paint()..color = Colors.white);
  }

  @override
  bool shouldRepaint(_CapRingPainter old) => old.progress != progress;
}

/// A short coin burst played when a reward lands.
class _BurstPainter extends CustomPainter {
  final double t; // 0..1
  _BurstPainter({required this.t});

  @override
  void paint(Canvas canvas, Size size) {
    if (t <= 0 || t >= 1) return;
    final center = Offset(size.width / 2, size.height / 2);
    final eased = Curves.easeOutCubic.transform(t);
    final fade = (1 - t).clamp(0.0, 1.0);
    for (var i = 0; i < 12; i++) {
      final angle = (i / 12) * 2 * math.pi;
      final dist = 30 + eased * 78;
      final p = Offset(center.dx + dist * math.cos(angle), center.dy + dist * math.sin(angle));
      final r = 6.5 * (1 - eased * 0.45);
      canvas.drawCircle(
        p,
        r,
        Paint()..color = const Color(0xFFFBBF24).withValues(alpha: 0.9 * fade),
      );
      canvas.drawCircle(
        p,
        r * 0.45,
        Paint()..color = Colors.white.withValues(alpha: 0.95 * fade),
      );
    }
  }

  @override
  bool shouldRepaint(_BurstPainter old) => old.t != t;
}
