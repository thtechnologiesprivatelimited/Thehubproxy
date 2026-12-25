import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:share_plus/share_plus.dart';

import '../../core/analytics.dart';
import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/buttons.dart';
import '../../widgets/glass.dart';
import '../share/share_link.dart';
import 'market_providers.dart';
import 'market_widgets.dart';

/// Refer & Earn, the ByteCoin half of referrals (the storage-GB screen lives in
/// features/referral). Everything here is server truth off [earnStatusProvider]
/// — the coin amounts, the percentages and the code all arrive from the API, so
/// tuning the programme never needs an app release.
///
/// This is the most valuable screen in the app, so it is built like it: a live
/// hero (radial spotlight + drifting shimmer bands + a ring of orbiting coin
/// dots, all one painter), the code as a physical perforated voucher, the
/// earnings split as a stacked bar rather than two bare numbers, and the
/// programme itself drawn as a three-stop journey with the real server numbers
/// on reward chips.
///
/// Cost control: exactly ONE repeating controller feeds the hero painter through
/// an AnimatedBuilder inside a RepaintBoundary — no setState per frame, and the
/// ticker mutes itself whenever this route is not the visible one.
class ReferEarnScreen extends ConsumerStatefulWidget {
  const ReferEarnScreen({super.key});

  @override
  ConsumerState<ReferEarnScreen> createState() => _ReferEarnScreenState();
}

class _ReferEarnScreenState extends ConsumerState<ReferEarnScreen>
    with TickerProviderStateMixin {
  /// Ambient loop for the hero (orbit + shimmer). One controller, one painter.
  late final AnimationController _ambient = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 9000),
  )..repeat();

  /// Entry reveal for the hero glow — plays once, then stays at 1.
  late final AnimationController _entry = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 900),
  )..forward();

  /// Which affordance was just copied ('code' | 'link' | 'text'), for the
  /// check-mark swap. Cleared by [_copyTimer] so the state feels tactile
  /// instead of sticky.
  String? _copied;
  Timer? _copyTimer;

  @override
  void dispose() {
    _copyTimer?.cancel();
    _ambient.dispose();
    _entry.dispose();
    super.dispose();
  }

  // ── Shell ─────────────────────────────────────────────────────────────────

  @override
  Widget build(BuildContext context) {
    return AuroraScaffold(
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        elevation: 0,
        title: Text('Refer & Earn', style: AppText.title()),
      ),
      body: ref.watch(earnStatusProvider).when(
            loading: () => Center(
              child: CircularProgressIndicator(
                  strokeWidth: 2.4, color: AppColors.primary),
            ),
            error: _errorState,
            data: (status) => _content(status.referral),
          ),
    );
  }

  Widget _errorState(Object e, StackTrace _) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 32),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              width: 64,
              height: 64,
              alignment: Alignment.center,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: kCoinGold.withValues(alpha: 0.12),
                border: Border.all(color: kCoinGold.withValues(alpha: 0.28)),
              ),
              child: Icon(Icons.card_giftcard_rounded,
                  size: 28, color: kCoinGoldDeep),
            ),
            const SizedBox(height: 16),
            Text(
              apiErrorMessage(e, fallback: 'Could not load your referrals.'),
              textAlign: TextAlign.center,
              style: AppText.body(color: AppColors.textSecondary),
            ),
            const SizedBox(height: 10),
            TextButton(
              onPressed: () => ref.invalidate(earnStatusProvider),
              child: Text('Retry',
                  style: AppText.body(color: AppColors.primary)
                      .copyWith(fontWeight: FontWeight.w700)),
            ),
          ],
        ),
      ),
    );
  }

  Widget _content(ReferralEarn r) {
    final blocks = <Widget>[
      _hero(r),
      _codeTicket(r),
      _shareBlock(r),
      _earnings(r),
      _journey(r),
      _finePrint(),
    ];
    return RefreshIndicator(
      color: AppColors.primary,
      backgroundColor: AppColors.surface,
      onRefresh: () async {
        ref.invalidate(earnStatusProvider);
        ref.invalidate(walletProvider); // referral coins land in the wallet
      },
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 44),
        children: [
          for (var i = 0; i < blocks.length; i++)
            Padding(
              padding: const EdgeInsets.only(bottom: 20),
              child: blocks[i],
            )
                .animate()
                .fadeIn(duration: AppDur.entrance, delay: (60 * i).ms)
                .slideY(begin: 0.06, curve: Curves.easeOutCubic),
        ],
      ),
    );
  }

  // ── Hero ──────────────────────────────────────────────────────────────────

  /// Aurora slab + a live painter behind the total: a soft radial spotlight, two
  /// slow diagonal shimmer bands, and a ring of coin dots orbiting the number.
  Widget _hero(ReferralEarn r) {
    final total = r.totalEarned;
    return Container(
      decoration: BoxDecoration(
        gradient: AppGradients.aurora,
        borderRadius: BorderRadius.circular(AppRadii.card),
        boxShadow: [
          auroraGlow(AppColors.accentIndigo,
              opacity: 0.30, blur: 30, offset: const Offset(0, 14)),
        ],
      ),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(AppRadii.card),
        child: Stack(
          children: [
            Positioned.fill(
              child: RepaintBoundary(
                child: AnimatedBuilder(
                  animation: Listenable.merge([_ambient, _entry]),
                  builder: (_, _) => CustomPaint(
                    painter: _HeroAuraPainter(
                      t: _ambient.value,
                      entry: Curves.easeOutCubic.transform(_entry.value),
                    ),
                  ),
                ),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 20, 20, 18),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  _heroBadge('LIFETIME REFERRAL EARNINGS'),
                  const SizedBox(height: 22),
                  Row(
                    crossAxisAlignment: CrossAxisAlignment.center,
                    children: [
                      const CoinIcon(size: 34),
                      const SizedBox(width: 13),
                      TweenAnimationBuilder<double>(
                        tween: Tween(begin: 0, end: total.toDouble()),
                        duration: AppDur.ringFill,
                        curve: Curves.easeOutCubic,
                        builder: (_, v, _) => Text(
                          '${v.round()}',
                          style: AppText.number(44,
                              weight: FontWeight.w800, color: Colors.white),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 6),
                  Text(
                    'worth about ${coinsToInr(total)} in any ByteBox store',
                    style: AppText.tabular(
                        AppText.caption(color: Colors.white.withValues(alpha: 0.85))),
                  ),
                  const SizedBox(height: 20),
                  _heroStrip(r),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _heroBadge(String label) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 5),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.18),
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: Colors.white.withValues(alpha: 0.26)),
      ),
      child: Text(label,
          style: AppText.overline(color: Colors.white)
              .copyWith(letterSpacing: 1.5)),
    );
  }

  /// Three server facts, side by side: how many joined, and the two cuts the
  /// user keeps forever.
  Widget _heroStrip(ReferralEarn r) {
    return Container(
      padding: const EdgeInsets.symmetric(vertical: 12, horizontal: 6),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.14),
        borderRadius: BorderRadius.circular(AppRadii.chip + 4),
        border: Border.all(color: Colors.white.withValues(alpha: 0.16)),
      ),
      child: IntrinsicHeight(
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            _heroStat('${r.invited}', r.invited == 1 ? 'FRIEND' : 'FRIENDS'),
            _heroRule(),
            _heroStat('${r.packPct}%', 'OF PACKS'),
            _heroRule(),
            _heroStat('${r.feePct}%', 'OF FEES'),
          ],
        ),
      ),
    );
  }

  Widget _heroRule() => Container(
        width: 1,
        margin: const EdgeInsets.symmetric(vertical: 2),
        color: Colors.white.withValues(alpha: 0.18),
      );

  Widget _heroStat(String value, String label) {
    return Expanded(
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Text(value,
              style: AppText.number(17,
                  weight: FontWeight.w800, color: Colors.white)),
          const SizedBox(height: 3),
          Text(label,
              style: AppText.overline(
                      color: Colors.white.withValues(alpha: 0.78))
                  .copyWith(fontSize: 9.5, letterSpacing: 1.2)),
        ],
      ),
    );
  }

  // ── The voucher ───────────────────────────────────────────────────────────

  /// The code, drawn as a physical ticket: gold plate, punched notches, a
  /// perforated dashed edge and a tear line above the copy strip. The link is
  /// the hero mechanic — it applies the code by itself — so it gets its own
  /// line on the ticket with a dedicated copy affordance.
  Widget _codeTicket(ReferralEarn r) {
    final hasCode = r.code.isNotEmpty;
    final hasLink = hasCode && r.shareUrl.isNotEmpty;
    const tearFromBottom = 72.0; // keeps the painted tear line inside the gap
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const SectionEyebrow('YOUR INVITE CODE'),
        CustomPaint(
          painter: _TicketPainter(tearFromBottom: tearFromBottom, dim: !hasCode),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(18, 20, 18, 16),
            child: Column(
              children: [
                Text(
                  hasCode ? 'YOUR GOLDEN TICKET' : 'PREPARING YOUR CODE',
                  style: AppText.overline(
                      color: hasCode ? kCoinGoldDeep : AppColors.textTertiary),
                ),
                const SizedBox(height: 12),
                FittedBox(
                  fit: BoxFit.scaleDown,
                  child: Text(
                    hasCode ? r.code : '••••••',
                    style: AppText.number(
                      32,
                      weight: FontWeight.w800,
                      color: hasCode ? kCoinGoldDeep : AppColors.textTertiary,
                      spacing: 7,
                    ),
                  ),
                ),
                const SizedBox(height: 10),
                Text(
                  hasCode
                      ? (hasLink
                          ? 'One tap on your link and the code applies itself — '
                              '${r.inviteeCoins} ByteCoins land at signup, no typing.'
                          : 'They enter it at signup and get ${r.inviteeCoins} ByteCoins on the spot.')
                      : 'Your code appears here as soon as your account finishes setting up.',
                  textAlign: TextAlign.center,
                  style: AppText.tabular(
                      AppText.caption(color: AppColors.textSecondary)),
                ),
                if (hasLink) ...[
                  const SizedBox(height: 12),
                  _ticketLink(r),
                ],
                const SizedBox(height: 20), // the tear line is painted here
                SizedBox(
                  height: 46,
                  child: _CopyPlate(
                    label: 'Copy code',
                    icon: Icons.content_copy_rounded,
                    done: _copied == 'code',
                    onTap: hasCode ? () => _copy('code', r.code) : null,
                  ),
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }

  /// The shareUrl, printed on the ticket like a boarding-pass barcode line:
  /// tap anywhere on it to copy, and the trailing glyph swaps to a check.
  Widget _ticketLink(ReferralEarn r) {
    final done = _copied == 'link';
    return Material(
      color: Colors.transparent,
      child: InkWell(
        borderRadius: BorderRadius.circular(11),
        onTap: () => _copy('link', r.shareUrl),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          decoration: BoxDecoration(
            color: kCoinGold.withValues(alpha: 0.10),
            borderRadius: BorderRadius.circular(11),
            border: Border.all(
                color: kCoinGold.withValues(alpha: done ? 0.55 : 0.26)),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(Icons.link_rounded, size: 15, color: kCoinGoldDeep),
              const SizedBox(width: 7),
              Flexible(
                child: Text(
                  r.shareUrl.replaceFirst(RegExp(r'^https?://'), ''),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppText.tabular(AppText.caption(color: kCoinGoldDeep))
                      .copyWith(fontWeight: FontWeight.w700),
                ),
              ),
              const SizedBox(width: 8),
              AnimatedSwitcher(
                duration: AppDur.standard,
                switchInCurve: Curves.easeOutBack,
                transitionBuilder: (child, anim) => ScaleTransition(
                  scale: anim,
                  child: FadeTransition(opacity: anim, child: child),
                ),
                child: Icon(
                  done ? Icons.check_rounded : Icons.content_copy_rounded,
                  key: ValueKey(done),
                  size: 14,
                  color: kCoinGoldDeep,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  // ── Share ─────────────────────────────────────────────────────────────────

  Widget _shareBlock(ReferralEarn r) {
    final hasCode = r.code.isNotEmpty;
    return Column(
      children: [
        Builder(
          builder: (btnContext) => GradientButton(
            label: 'Invite friends',
            icon: Icons.ios_share_rounded,
            height: 56,
            onPressed: hasCode ? () => _invite(btnContext, r) : null,
          ),
        ),
        const SizedBox(height: 10),
        Row(
          children: [
            Expanded(
              child: _QuickAction(
                icon: Icons.link_rounded,
                label: 'Copy link',
                done: _copied == 'link',
                onTap: hasCode ? () => _copy('link', _link(r)) : null,
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: _QuickAction(
                icon: Icons.forum_rounded,
                label: 'Copy message',
                done: _copied == 'text',
                onTap: hasCode ? () => _copy('text', _inviteText(r)) : null,
              ),
            ),
          ],
        ),
        const SizedBox(height: 10),
        Text(
          hasCode
              ? 'Every friend who joins through your link is yours for life.'
              : 'Sharing unlocks the moment your code is ready.',
          textAlign: TextAlign.center,
          style: AppText.caption(color: AppColors.textTertiary),
        ),
      ],
    );
  }

  String _link(ReferralEarn r) =>
      r.shareUrl.isEmpty ? 'https://byteboxapp.com/download' : r.shareUrl;

  /// The link leads: it applies the code on its own, so the message opens with
  /// it. Only when there is no shareUrl does the code carry the invite.
  String _inviteText(ReferralEarn r) {
    if (r.shareUrl.isNotEmpty) {
      return 'Get ${r.inviteeCoins} free ByteCoins on ByteBox — just tap my '
          'invite link: ${r.shareUrl}';
    }
    return 'Get ${r.inviteeCoins} free ByteCoins on ByteBox — sign up with my '
        'code ${r.code}\n${_link(r)}';
  }

  Future<void> _copy(String key, String value) async {
    // Captured before the await: the button can be gone by the time we return.
    final messenger = ScaffoldMessenger.of(context);
    ref.read(analyticsProvider).referralCodeCopied();
    unawaited(HapticFeedback.selectionClick());
    await Clipboard.setData(ClipboardData(text: value));
    if (!mounted) return;
    setState(() => _copied = key);
    _copyTimer?.cancel();
    _copyTimer = Timer(const Duration(milliseconds: 1900), () {
      if (mounted) setState(() => _copied = null);
    });
    messenger
      ..clearSnackBars()
      ..showSnackBar(SnackBar(
        behavior: SnackBarBehavior.floating,
        backgroundColor: kCoinGoldDeep,
        duration: const Duration(milliseconds: 1400),
        content: Text(
          switch (key) {
            'link' => 'Invite link copied',
            'text' => 'Invite message copied',
            _ => 'Code copied',
          },
          style: AppText.body(color: Colors.white),
        ),
      ));
  }

  void _invite(BuildContext btnContext, ReferralEarn r) {
    ref.read(analyticsProvider).referralShared();
    Share.share(
      _inviteText(r),
      subject: 'Join me on ByteBox',
      sharePositionOrigin: shareOriginFrom(btnContext),
    );
  }

  // ── Earnings breakdown ────────────────────────────────────────────────────

  /// Not two bare numbers: one stacked bar (bonuses vs commission) with a
  /// legend, and a real pitch when nothing has landed yet.
  Widget _earnings(ReferralEarn r) {
    final total = r.totalEarned;
    final bonusFrac = total == 0 ? 0.0 : r.bonusEarned / total;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const SectionEyebrow('YOUR EARNINGS'),
        GlassCard(
          padding: const EdgeInsets.fromLTRB(18, 16, 18, 18),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text('Lifetime total',
                        style: AppText.body(color: AppColors.textSecondary)),
                  ),
                  CoinChip(coins: total, size: 18, color: kCoinGoldDeep),
                ],
              ),
              const SizedBox(height: 16),
              TweenAnimationBuilder<double>(
                tween: Tween(begin: 0, end: total == 0 ? 0.0 : 1.0),
                duration: AppDur.ringFill,
                curve: Curves.easeOutCubic,
                builder: (_, v, _) => SizedBox(
                  width: double.infinity,
                  height: 16,
                  child: CustomPaint(
                    painter: _SplitBarPainter(
                      t: v,
                      bonusFrac: bonusFrac,
                      track: AppColors.surfacePressed,
                      trackBorder: AppColors.borderSubtle,
                      commission: AppColors.primary,
                    ),
                  ),
                ),
              ),
              const SizedBox(height: 16),
              if (total == 0)
                _firstInvitePitch()
              else ...[
                _legendRow(
                  color: kCoinGold,
                  label: 'Signup bonuses',
                  detail: '${r.inviterCoins} per friend who buys',
                  coins: r.bonusEarned,
                ),
                const SizedBox(height: 12),
                _legendRow(
                  color: AppColors.primary,
                  label: 'Lifetime commission',
                  detail: '${r.packPct}% of packs · ${r.feePct}% of store fees',
                  coins: r.commission,
                ),
              ],
            ],
          ),
        ),
      ],
    );
  }

  Widget _legendRow({
    required Color color,
    required String label,
    required String detail,
    required int coins,
  }) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Container(
          width: 10,
          height: 10,
          margin: const EdgeInsets.only(top: 5),
          decoration: BoxDecoration(shape: BoxShape.circle, color: color),
        ),
        const SizedBox(width: 10),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(label,
                  style: AppText.body().copyWith(fontWeight: FontWeight.w700)),
              const SizedBox(height: 2),
              Text(detail,
                  style: AppText.tabular(
                      AppText.caption(color: AppColors.textTertiary))),
            ],
          ),
        ),
        const SizedBox(width: 10),
        Column(
          crossAxisAlignment: CrossAxisAlignment.end,
          children: [
            Text('$coins',
                style: AppText.number(17, weight: FontWeight.w800)),
            const SizedBox(height: 2),
            Text(coinsToInr(coins),
                style: AppText.tabular(
                    AppText.caption(color: AppColors.textTertiary))),
          ],
        ),
      ],
    );
  }

  Widget _firstInvitePitch() {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Container(
          width: 42,
          height: 42,
          alignment: Alignment.center,
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(13),
            color: kCoinGold.withValues(alpha: 0.14),
            border: Border.all(color: kCoinGold.withValues(alpha: 0.28)),
          ),
          child: Icon(Icons.rocket_launch_rounded, size: 20, color: kCoinGoldDeep),
        ),
        const SizedBox(width: 12),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text('Your first invite starts here',
                  style: AppText.body().copyWith(fontWeight: FontWeight.w700)),
              const SizedBox(height: 3),
              Text(
                'Send your code to one friend today. Their bonus is instant, and your share of everything they buy never stops.',
                style: AppText.caption(color: AppColors.textTertiary),
              ),
            ],
          ),
        ),
      ],
    );
  }

  // ── The journey ───────────────────────────────────────────────────────────

  /// Three stops on a connected timeline, each carrying the real server numbers
  /// on gold reward chips.
  Widget _journey(ReferralEarn r) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const SectionEyebrow('HOW IT WORKS'),
        GlassCard(
          padding: const EdgeInsets.fromLTRB(18, 18, 18, 18),
          child: Column(
            children: [
              _step(
                n: 1,
                last: false,
                title: 'Share your code',
                body:
                    'Your friend signs up with it and lands ${r.inviteeCoins} ByteCoins straight away.',
                chips: [
                  _Reward(value: '+${r.inviteeCoins}', label: 'for them', coin: true),
                ],
              ),
              _step(
                n: 2,
                last: false,
                title: 'They make their first purchase',
                body:
                    'A one-time bonus lands in your wallet, once for every friend you bring.',
                chips: [
                  _Reward(value: '+${r.inviterCoins}', label: 'for you', coin: true),
                ],
              ),
              _step(
                n: 3,
                last: true,
                title: 'You keep earning, for life',
                body:
                    'A cut of every coin pack they buy, plus a cut of the platform fee on everything they buy in stores.',
                chips: [
                  _Reward(value: '${r.packPct}%', label: 'of packs'),
                  _Reward(value: '${r.feePct}%', label: 'of store fees'),
                  _Reward(value: '∞', label: 'forever'),
                ],
              ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _step({
    required int n,
    required bool last,
    required String title,
    required String body,
    required List<_Reward> chips,
  }) {
    return IntrinsicHeight(
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          SizedBox(
            width: 32,
            child: Column(
              children: [
                Container(
                  width: 30,
                  height: 30,
                  alignment: Alignment.center,
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    gradient: kCoinGradient,
                    boxShadow: [
                      BoxShadow(
                        color: kCoinGold.withValues(alpha: 0.38),
                        blurRadius: 10,
                        offset: const Offset(0, 3),
                      ),
                    ],
                  ),
                  child: Text('$n',
                      style: AppText.number(13,
                          weight: FontWeight.w800, color: Colors.white)),
                ),
                if (!last)
                  Expanded(
                    child: Container(
                      width: 2,
                      margin: const EdgeInsets.symmetric(vertical: 4),
                      decoration: BoxDecoration(
                        borderRadius: BorderRadius.circular(1),
                        gradient: LinearGradient(
                          begin: Alignment.topCenter,
                          end: Alignment.bottomCenter,
                          colors: [
                            kCoinGold.withValues(alpha: 0.55),
                            kCoinGold.withValues(alpha: 0.16),
                          ],
                        ),
                      ),
                    ),
                  ),
              ],
            ),
          ),
          const SizedBox(width: 14),
          Expanded(
            child: Padding(
              padding: EdgeInsets.only(bottom: last ? 0 : 20),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(title,
                      style:
                          AppText.title().copyWith(fontWeight: FontWeight.w700)),
                  const SizedBox(height: 4),
                  Text(body,
                      style: AppText.tabular(
                          AppText.caption(color: AppColors.textTertiary))),
                  const SizedBox(height: 10),
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [for (final c in chips) _rewardChip(c)],
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _rewardChip(_Reward r) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      decoration: BoxDecoration(
        color: kCoinGold.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: kCoinGold.withValues(alpha: 0.30)),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (r.coin) ...[
            const CoinIcon(size: 14),
            const SizedBox(width: 6),
          ],
          Text(r.value,
              style: AppText.number(13,
                  weight: FontWeight.w800, color: kCoinGoldDeep)),
          const SizedBox(width: 5),
          Text(r.label, style: AppText.caption(color: kCoinGoldDeep)),
        ],
      ),
    );
  }

  // ── Fine print ────────────────────────────────────────────────────────────

  Widget _finePrint() {
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 4),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(Icons.info_outline_rounded, size: 13, color: AppColors.textTertiary),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              'Referral and bonus coins can be spent in any ByteBox store. Coins earned as commission from real purchases count towards withdrawals.',
              style: AppText.caption(color: AppColors.textTertiary)
                  .copyWith(height: 1.5),
            ),
          ),
        ],
      ),
    );
  }
}

/// One reward chip on a journey step.
class _Reward {
  final String value;
  final String label;
  final bool coin;
  const _Reward({required this.value, required this.label, this.coin = false});
}

// ── Tactile pieces ──────────────────────────────────────────────────────────

/// The voucher's copy strip: a gold slab that swaps to a check on success.
class _CopyPlate extends StatefulWidget {
  final String label;
  final IconData icon;
  final bool done;
  final VoidCallback? onTap;
  const _CopyPlate({
    required this.label,
    required this.icon,
    required this.done,
    required this.onTap,
  });

  @override
  State<_CopyPlate> createState() => _CopyPlateState();
}

class _CopyPlateState extends State<_CopyPlate> {
  bool _pressed = false;

  @override
  Widget build(BuildContext context) {
    final enabled = widget.onTap != null;
    return GestureDetector(
      onTapDown: enabled ? (_) => setState(() => _pressed = true) : null,
      onTapCancel: () => setState(() => _pressed = false),
      onTapUp: (_) => setState(() => _pressed = false),
      onTap: widget.onTap,
      child: AnimatedScale(
        scale: _pressed ? 0.96 : 1.0,
        duration: AppDur.micro,
        curve: Curves.easeOutBack,
        child: Container(
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(AppRadii.button),
            gradient: enabled ? kCoinGradient : null,
            color: enabled ? null : AppColors.surfacePressed,
            boxShadow: enabled
                ? [
                    BoxShadow(
                      color: kCoinGold.withValues(alpha: 0.34),
                      blurRadius: 14,
                      offset: const Offset(0, 5),
                    ),
                  ]
                : null,
          ),
          child: Center(
            child: AnimatedSwitcher(
              duration: AppDur.standard,
              switchInCurve: Curves.easeOutBack,
              transitionBuilder: (child, anim) => ScaleTransition(
                scale: anim,
                child: FadeTransition(opacity: anim, child: child),
              ),
              child: Row(
                key: ValueKey(widget.done),
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(
                    widget.done ? Icons.check_rounded : widget.icon,
                    size: 18,
                    color: enabled ? Colors.white : AppColors.textTertiary,
                  ),
                  const SizedBox(width: 9),
                  Text(
                    widget.done ? 'Copied!' : widget.label,
                    style: AppText.title(
                            color: enabled ? Colors.white : AppColors.textTertiary)
                        .copyWith(fontWeight: FontWeight.w700, letterSpacing: 0.2),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// A secondary share affordance with the same check-mark swap.
class _QuickAction extends StatelessWidget {
  final IconData icon;
  final String label;
  final bool done;
  final VoidCallback? onTap;
  const _QuickAction({
    required this.icon,
    required this.label,
    required this.done,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final enabled = onTap != null;
    return Material(
      color: Colors.transparent,
      child: InkWell(
        borderRadius: BorderRadius.circular(AppRadii.button),
        onTap: onTap,
        child: Container(
          height: 46,
          decoration: BoxDecoration(
            color: AppColors.surface,
            borderRadius: BorderRadius.circular(AppRadii.button),
            border: Border.all(
              color: done ? kCoinGold.withValues(alpha: 0.55) : AppColors.borderSubtle,
            ),
            boxShadow: [cardShadow],
          ),
          child: Center(
            child: AnimatedSwitcher(
              duration: AppDur.standard,
              switchInCurve: Curves.easeOutBack,
              transitionBuilder: (child, anim) => ScaleTransition(
                scale: anim,
                child: FadeTransition(opacity: anim, child: child),
              ),
              child: Row(
                key: ValueKey(done),
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(
                    done ? Icons.check_rounded : icon,
                    size: 17,
                    color: done
                        ? kCoinGoldDeep
                        : (enabled ? AppColors.textPrimary : AppColors.textTertiary),
                  ),
                  const SizedBox(width: 8),
                  Flexible(
                    child: Text(
                      done ? 'Copied' : label,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppText.body(
                        color: done
                            ? kCoinGoldDeep
                            : (enabled
                                ? AppColors.textPrimary
                                : AppColors.textTertiary),
                      ).copyWith(fontWeight: FontWeight.w700),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

// ── Painters ────────────────────────────────────────────────────────────────

/// The hero's living light: a radial spotlight that breathes behind the total,
/// two slow diagonal shimmer bands, and a ring of coin dots orbiting the number.
/// Everything scales in off [entry] so the card arrives rather than appears.
class _HeroAuraPainter extends CustomPainter {
  final double t; // 0..1, loops
  final double entry; // 0..1, plays once
  _HeroAuraPainter({required this.t, required this.entry});

  static const _dots = 11;

  @override
  void paint(Canvas canvas, Size size) {
    if (entry <= 0) return;
    final turn = t * 2 * math.pi;
    final focus = Offset(size.width * 0.30, size.height * 0.50);

    // 1. The spotlight — a soft radial bloom that breathes.
    final glowR = size.shortestSide * (1.05 + 0.05 * math.sin(turn)) * entry;
    canvas.drawCircle(
      focus,
      glowR,
      Paint()
        ..shader = RadialGradient(
          colors: [
            Colors.white.withValues(alpha: 0.26 * entry),
            Colors.white.withValues(alpha: 0.08 * entry),
            Colors.white.withValues(alpha: 0),
          ],
          stops: const [0.0, 0.42, 1.0],
        ).createShader(Rect.fromCircle(center: focus, radius: glowR)),
    );

    // 2. Shimmer bands — two skewed sheets drifting across the slab.
    for (var i = 0; i < 2; i++) {
      final phase = (t + i * 0.5) % 1.0;
      final x = phase * (size.width + 320) - 160;
      const w = 54.0;
      const skew = 46.0;
      final band = Path()
        ..moveTo(x, -12)
        ..lineTo(x + w, -12)
        ..lineTo(x + w - skew, size.height + 12)
        ..lineTo(x - skew, size.height + 12)
        ..close();
      canvas.drawPath(
        band,
        Paint()
          ..shader = LinearGradient(
            colors: [
              Colors.white.withValues(alpha: 0),
              Colors.white.withValues(alpha: 0.11 * entry),
              Colors.white.withValues(alpha: 0),
            ],
          ).createShader(Rect.fromLTWH(x - skew, 0, w + skew, size.height)),
      );
    }

    // 3. Orbiting coin dots around the total.
    final rx = size.width * 0.40 * entry;
    final ry = size.height * 0.44 * entry;
    for (var i = 0; i < _dots; i++) {
      final a = turn + (i / _dots) * 2 * math.pi;
      final p = Offset(focus.dx + rx * math.cos(a), focus.dy + ry * math.sin(a));
      // Dots on the far side of the orbit read smaller and fainter.
      final depth = 0.55 + 0.45 * math.sin(a + math.pi / 2);
      final r = (1.6 + 2.4 * depth);
      canvas.drawCircle(
        p,
        r * 2.1,
        Paint()..color = const Color(0xFFFBBF24).withValues(alpha: 0.16 * depth * entry),
      );
      canvas.drawCircle(
        p,
        r,
        Paint()
          ..color = Color.lerp(const Color(0xFFFBBF24), Colors.white, depth * 0.6)!
              .withValues(alpha: (0.35 + 0.5 * depth) * entry),
      );
    }
  }

  @override
  bool shouldRepaint(_HeroAuraPainter old) => old.t != t || old.entry != entry;
}

/// The voucher plate: a gold-tinted ticket with punched side notches, a
/// perforated dashed edge, and a tear line above the copy strip.
class _TicketPainter extends CustomPainter {
  final double tearFromBottom;
  final bool dim;
  _TicketPainter({required this.tearFromBottom, required this.dim});

  @override
  void paint(Canvas canvas, Size size) {
    final tearY = size.height - tearFromBottom;
    const notchR = 9.0;

    final plate = Path()
      ..addRRect(RRect.fromRectAndRadius(
          Offset.zero & size, const Radius.circular(18)));
    final notches = Path()
      ..addOval(Rect.fromCircle(center: Offset(0, tearY), radius: notchR))
      ..addOval(
          Rect.fromCircle(center: Offset(size.width, tearY), radius: notchR));
    final ticket = Path.combine(PathOperation.difference, plate, notches);

    // Body.
    canvas.drawPath(
      ticket,
      Paint()
        ..shader = LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [
            kCoinGold.withValues(alpha: dim ? 0.05 : 0.17),
            kCoinGoldDeep.withValues(alpha: dim ? 0.03 : 0.06),
          ],
        ).createShader(Offset.zero & size),
    );
    canvas.drawPath(
      ticket,
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 1.2
        ..color = kCoinGold.withValues(alpha: dim ? 0.18 : 0.42),
    );

    final dash = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.1
      ..strokeCap = StrokeCap.round
      ..color = kCoinGold.withValues(alpha: dim ? 0.14 : 0.34);

    // Perforated inner edge.
    final inner = Path()
      ..addRRect(RRect.fromRectAndRadius(
        Rect.fromLTWH(6, 6, size.width - 12, size.height - 12),
        const Radius.circular(13),
      ));
    _dashed(canvas, inner, dash, dashLen: 4, gap: 5);

    // Tear line between the notches.
    final tear = Path()
      ..moveTo(notchR + 4, tearY)
      ..lineTo(size.width - notchR - 4, tearY);
    _dashed(canvas, tear, dash, dashLen: 5, gap: 5);
  }

  void _dashed(Canvas canvas, Path path, Paint paint,
      {required double dashLen, required double gap}) {
    for (final m in path.computeMetrics()) {
      var d = 0.0;
      while (d < m.length) {
        final end = math.min(d + dashLen, m.length);
        canvas.drawPath(m.extractPath(d, end), paint);
        d = end + gap;
      }
    }
  }

  @override
  bool shouldRepaint(_TicketPainter old) =>
      old.tearFromBottom != tearFromBottom || old.dim != dim;
}

/// The earnings split: one rounded track filled by a gold bonus segment and a
/// blue commission segment, growing from empty on entry.
class _SplitBarPainter extends CustomPainter {
  final double t; // 0..1 grow
  final double bonusFrac; // 0..1 share of the fill that is bonus
  final Color track;
  final Color trackBorder;
  final Color commission;
  _SplitBarPainter({
    required this.t,
    required this.bonusFrac,
    required this.track,
    required this.trackBorder,
    required this.commission,
  });

  @override
  void paint(Canvas canvas, Size size) {
    final rr = RRect.fromRectAndRadius(
        Offset.zero & size, Radius.circular(size.height / 2));

    canvas.drawRRect(rr, Paint()..color = track);
    canvas.drawRRect(
      rr,
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 1
        ..color = trackBorder,
    );

    if (t <= 0) return;
    canvas.save();
    canvas.clipRRect(rr);

    final w = size.width * t;
    final split = w * bonusFrac.clamp(0.0, 1.0);
    final full = Offset.zero & Size(size.width, size.height);

    if (split > 0) {
      canvas.drawRect(
        Rect.fromLTWH(0, 0, split, size.height),
        Paint()
          ..shader = const LinearGradient(
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
            colors: [Color(0xFFFBBF24), kCoinGoldDeep],
          ).createShader(full),
      );
    }
    if (split < w) {
      canvas.drawRect(
        Rect.fromLTWH(split, 0, w - split, size.height),
        Paint()
          ..shader = LinearGradient(
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
            colors: [
              commission.withValues(alpha: 0.85),
              commission,
            ],
          ).createShader(full),
      );
    }
    // Hairline gap so the two segments never smear into one another.
    if (split > 1 && split < w - 1) {
      canvas.drawRect(
        Rect.fromLTWH(split - 1.2, 0, 2.4, size.height),
        Paint()..color = Colors.white.withValues(alpha: 0.9),
      );
    }
    canvas.restore();
  }

  @override
  bool shouldRepaint(_SplitBarPainter old) =>
      old.t != t ||
      old.bonusFrac != bonusFrac ||
      old.track != track ||
      old.commission != commission;
}
