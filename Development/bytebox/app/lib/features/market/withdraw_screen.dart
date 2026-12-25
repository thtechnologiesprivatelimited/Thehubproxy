import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/buttons.dart';
import '../../widgets/glass.dart';
import 'market_providers.dart';
import 'market_widgets.dart';

const _networks = ['USDT-TRC20', 'USDT-ERC20', 'USDT-BEP20'];

/// Request a USDT payout of earned coins. Coins are held server-side at
/// request time; a rejected request returns them to the wallet.
class WithdrawScreen extends ConsumerStatefulWidget {
  const WithdrawScreen({super.key});

  @override
  ConsumerState<WithdrawScreen> createState() => _WithdrawScreenState();
}

class _WithdrawScreenState extends ConsumerState<WithdrawScreen> {
  final _amount = TextEditingController();
  final _address = TextEditingController();
  String _network = _networks.first;
  bool _submitting = false;

  @override
  void dispose() {
    _amount.dispose();
    _address.dispose();
    super.dispose();
  }

  int get _amountCoins => int.tryParse(_amount.text.trim()) ?? 0;

  Future<void> _submit() async {
    final messenger = ScaffoldMessenger.of(context);
    final navigator = Navigator.of(context);
    final wallet = ref.read(walletProvider).asData?.value;
    final amount = _amountCoins;
    final address = _address.text.trim();
    final minCoins = wallet?.minWithdrawalCoins ?? 1000;
    // Only sale earnings cash out; purchased coins are spend-only.
    final available = wallet?.withdrawableCoins ?? 0;

    if (amount < minCoins) {
      _snack(messenger, 'Minimum is 1000 coins');
      return;
    }
    if (amount > available) {
      _snack(messenger, 'Only coins earned from sales can be withdrawn');
      return;
    }
    if (address.length < 10) {
      _snack(messenger, 'That address looks too short');
      return;
    }

    setState(() => _submitting = true);
    try {
      await ref.read(apiClientProvider).createWithdrawal(
            amountCoins: amount,
            cryptoAddress: address,
            cryptoNetwork: _network,
          );
      if (!mounted) return;
      ref.invalidate(walletProvider);
      ref.invalidate(withdrawalsProvider);
      navigator.pop();
      messenger.showSnackBar(SnackBar(
        behavior: SnackBarBehavior.floating,
        backgroundColor: AppColors.success,
        content: const Text(
            'Withdrawal requested. It will be processed within 24–48 hours.'),
      ));
    } catch (e) {
      if (!mounted) return;
      setState(() => _submitting = false);
      _snack(messenger, apiErrorMessage(e));
    }
  }

  void _snack(ScaffoldMessengerState messenger, String message) {
    messenger
      ..clearSnackBars()
      ..showSnackBar(SnackBar(
        behavior: SnackBarBehavior.floating,
        backgroundColor: AppColors.danger,
        content: Text(message),
      ));
  }

  @override
  Widget build(BuildContext context) {
    final wallet = ref.watch(walletProvider).asData?.value;
    final blocks = <Widget>[
      _infoCard(),
      _formCard(wallet),
      _history(),
    ];
    return AuroraScaffold(
      appBar: AppBar(title: Text('Withdraw', style: AppText.title())),
      body: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 40),
        children: [
          for (var i = 0; i < blocks.length; i++)
            Padding(
              padding: const EdgeInsets.only(bottom: 18),
              child: blocks[i],
            )
                .animate()
                .fadeIn(duration: AppDur.entrance, delay: (40 * i).ms)
                .slideY(begin: 0.05, curve: Curves.easeOutCubic),
        ],
      ),
    );
  }

  // ── Info ──────────────────────────────────────────────────────────────────

  Widget _infoCard() {
    return GlassCard(
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const AuroraIconTile(icon: Icons.info_outline_rounded, size: 38, iconSize: 19),
          const SizedBox(width: 12),
          Expanded(
            child: Text(
              'Your coins convert at a fixed rate: 1000 coins = ₹500. Payouts '
              'are sent as USDT to the address below, usually within 24–48 '
              "hours. If a request can't be processed, the coins return to "
              'your wallet.',
              style: AppText.caption(color: AppColors.textSecondary),
            ),
          ),
        ],
      ),
    );
  }

  // ── Form ──────────────────────────────────────────────────────────────────

  OutlineInputBorder _border(Color color, {double width = 1}) =>
      OutlineInputBorder(
        borderRadius: BorderRadius.circular(AppRadii.button),
        borderSide: BorderSide(color: color, width: width),
      );

  InputDecoration _decoration({required String label, String? helper}) {
    return InputDecoration(
      isDense: true,
      filled: true,
      fillColor: AppColors.surface,
      labelText: label,
      labelStyle: AppText.body(color: AppColors.textTertiary),
      helperText: helper,
      helperStyle: AppText.tabular(AppText.caption(color: AppColors.textTertiary)),
      contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 16),
      enabledBorder: _border(AppColors.borderGlass),
      disabledBorder: _border(AppColors.borderSubtle),
      focusedBorder: _border(AppColors.primary, width: 1.6),
      border: _border(AppColors.borderGlass),
    );
  }

  Widget _formCard(Wallet? wallet) {
    // The withdrawable amount, not the raw balance: purchased coins never
    // cash out, only sale earnings do.
    final balance = wallet?.withdrawableCoins ?? 0;
    return GlassCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          TextField(
            controller: _amount,
            enabled: !_submitting,
            keyboardType: TextInputType.number,
            inputFormatters: [FilteringTextInputFormatter.digitsOnly],
            cursorColor: AppColors.primary,
            style: AppText.number(18, weight: FontWeight.w700),
            onChanged: (_) => setState(() {}),
            decoration: _decoration(
              label: 'Amount in coins',
              helper: '≈ ₹${_amountCoins ~/ 2}',
            ),
          ),
          const SizedBox(height: 4),
          Row(
            children: [
              Text('Withdrawable earnings: ',
                  style: AppText.caption(color: AppColors.textTertiary)),
              Text('$balance',
                  style: AppText.number(12,
                      weight: FontWeight.w700, color: AppColors.textSecondary)),
              Text(' coins',
                  style: AppText.caption(color: AppColors.textTertiary)),
              const Spacer(),
              TextButton(
                onPressed: _submitting
                    ? null
                    : () => setState(() => _amount.text = '$balance'),
                child: Text('Max',
                    style: AppText.caption(color: AppColors.primary)
                        .copyWith(fontWeight: FontWeight.w700)),
              ),
            ],
          ),
          const SizedBox(height: 8),
          TextField(
            controller: _address,
            enabled: !_submitting,
            autocorrect: false,
            enableSuggestions: false,
            cursorColor: AppColors.primary,
            style: AppText.tabular(AppText.body()),
            decoration: _decoration(label: 'USDT wallet address'),
          ),
          const SizedBox(height: 14),
          Text('Network', style: AppText.caption(color: AppColors.textTertiary)),
          const SizedBox(height: 8),
          Wrap(
            spacing: 8,
            children: [
              for (final n in _networks)
                ChoiceChip(
                  label: Text(
                    n,
                    style: AppText.caption(
                      color: _network == n
                          ? AppColors.primaryDark
                          : AppColors.textSecondary,
                    ).copyWith(fontWeight: FontWeight.w700),
                  ),
                  selected: _network == n,
                  onSelected: _submitting
                      ? null
                      : (_) => setState(() => _network = n),
                  selectedColor: AppColors.bannerTint,
                  backgroundColor: AppColors.surface,
                  checkmarkColor: AppColors.primary,
                  side: BorderSide(
                    color: _network == n
                        ? AppColors.primary
                        : AppColors.borderSubtle,
                  ),
                  shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(999)),
                ),
            ],
          ),
          const SizedBox(height: 18),
          GradientButton(
            label: 'Request withdrawal',
            loading: _submitting,
            onPressed: _submitting ? null : _submit,
          ),
        ],
      ),
    );
  }

  // ── History ───────────────────────────────────────────────────────────────

  Widget _history() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const SectionEyebrow('HISTORY'),
        ref.watch(withdrawalsProvider).when(
              data: (items) => items.isEmpty
                  ? const MarketEmpty(
                      icon: Icons.history_rounded, title: 'No withdrawals yet')
                  : Column(
                      children: [
                        for (final w in items)
                          Padding(
                            padding: const EdgeInsets.only(bottom: 10),
                            child: _historyRow(w),
                          ),
                      ],
                    ),
              loading: () => Padding(
                padding: const EdgeInsets.all(24),
                child: Center(
                    child:
                        CircularProgressIndicator(color: AppColors.primary)),
              ),
              error: (e, _) => Padding(
                padding: const EdgeInsets.all(4),
                child: Text(apiErrorMessage(e),
                    style: AppText.caption(color: AppColors.textSecondary)),
              ),
            ),
      ],
    );
  }

  Widget _historyRow(Withdrawal w) {
    return SolidCard(
      child: Row(
        children: [
          CoinChip(coins: w.amountCoins),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  '${w.cryptoNetwork} · ${_shortAddress(w.cryptoAddress)}',
                  style: AppText.tabular(AppText.caption(
                      color: AppColors.textSecondary))
                      .copyWith(fontWeight: FontWeight.w600),
                ),
                if (w.createdAt != null)
                  Text(_date(w.createdAt!),
                      style: AppText.caption(color: AppColors.textTertiary)),
                if (w.adminNote != null && w.adminNote!.isNotEmpty)
                  Text(w.adminNote!,
                      style: AppText.caption(color: AppColors.textTertiary)),
              ],
            ),
          ),
          const SizedBox(width: 8),
          _statusChip(w.status),
        ],
      ),
    );
  }

  Widget _statusChip(String status) {
    final Color bg;
    final Color fg;
    final String label;
    switch (status) {
      case 'paid':
        bg = AppColors.success.withValues(alpha: 0.12);
        fg = AppColors.success;
        label = 'Paid';
      case 'rejected':
        bg = AppColors.danger.withValues(alpha: 0.12);
        fg = AppColors.danger;
        label = 'Returned';
      default:
        bg = kCoinGold.withValues(alpha: 0.14);
        fg = kCoinGoldDeep;
        label = 'Pending';
    }
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(999),
      ),
      child: Text(label,
          style: AppText.caption(color: fg)
              .copyWith(fontSize: 11, fontWeight: FontWeight.w700)),
    );
  }

  String _shortAddress(String address) {
    if (address.length <= 12) return address;
    return '${address.substring(0, 6)}…${address.substring(address.length - 4)}';
  }

  String _date(String iso) {
    final d = DateTime.tryParse(iso)?.toLocal();
    if (d == null) return '';
    const months = [
      'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
      'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
    ];
    return '${d.day} ${months[d.month - 1]} ${d.year}';
  }
}
