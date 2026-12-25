import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/session.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';

/// Shown after an email signup until the account confirms the 6-digit code sent
/// to its email. Verifying flips the session user's `email_verified`, which the
/// RootGate reacts to by routing on to the app — no manual navigation here.
class EmailVerifyScreen extends ConsumerStatefulWidget {
  const EmailVerifyScreen({super.key});

  @override
  ConsumerState<EmailVerifyScreen> createState() => _EmailVerifyScreenState();
}

class _EmailVerifyScreenState extends ConsumerState<EmailVerifyScreen> {
  final _code = TextEditingController();
  bool _busy = false;
  String? _error;
  int _cooldown = 0;
  Timer? _timer;

  @override
  void dispose() {
    _timer?.cancel();
    _code.dispose();
    super.dispose();
  }

  void _startCooldown() {
    setState(() => _cooldown = 30);
    _timer?.cancel();
    _timer = Timer.periodic(const Duration(seconds: 1), (t) {
      if (!mounted) return t.cancel();
      setState(() => _cooldown--);
      if (_cooldown <= 0) t.cancel();
    });
  }

  Future<void> _verify() async {
    final code = _code.text.trim();
    if (code.length != 6) {
      setState(() => _error = 'Enter the 6-digit code from your email.');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(apiClientProvider).verifyEmail(code);
      // Pull the updated user (email_verified = true) so RootGate routes on.
      await ref.read(sessionProvider.notifier).refreshUser();
      // Widget is replaced by HomeShell on success; nothing else to do.
    } catch (e) {
      if (mounted) {
        setState(() {
          _error = apiErrorMessage(e, fallback: 'Could not verify. Please try again.');
          _busy = false;
        });
      }
    }
  }

  Future<void> _resend() async {
    if (_cooldown > 0 || _busy) return;
    final messenger = ScaffoldMessenger.of(context);
    try {
      await ref.read(apiClientProvider).resendEmailCode();
      _startCooldown();
      messenger.showSnackBar(const SnackBar(content: Text('A new code is on its way.')));
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(apiErrorMessage(e, fallback: 'Could not resend the code.'))));
    }
  }

  @override
  Widget build(BuildContext context) {
    final email = ref.watch(sessionProvider).user?.email ?? 'your email';
    return AuroraScaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(28, 24, 28, 24),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Container(
                  width: 84,
                  height: 84,
                  alignment: Alignment.center,
                  decoration: BoxDecoration(color: AppColors.bannerTint, borderRadius: BorderRadius.circular(26)),
                  child: const Icon(Icons.mark_email_read_outlined, size: 40, color: AppColors.primary),
                ),
                const SizedBox(height: 22),
                Text('Verify your email', textAlign: TextAlign.center, style: AppText.h1()),
                const SizedBox(height: 8),
                Text(
                  'We sent a 6-digit code to\n$email',
                  textAlign: TextAlign.center,
                  style: AppText.body(color: AppColors.textSecondary),
                ),
                const SizedBox(height: 26),
                TextField(
                  controller: _code,
                  autofocus: true,
                  keyboardType: TextInputType.number,
                  textAlign: TextAlign.center,
                  maxLength: 6,
                  inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(6)],
                  style: AppText.h1().copyWith(letterSpacing: 12),
                  onChanged: (v) {
                    if (_error != null) setState(() => _error = null);
                    if (v.trim().length == 6) _verify();
                  },
                  decoration: InputDecoration(
                    counterText: '',
                    hintText: '••••••',
                    hintStyle: AppText.h1(color: AppColors.textTertiary).copyWith(letterSpacing: 12),
                    filled: true,
                    fillColor: AppColors.surface,
                    border: OutlineInputBorder(borderRadius: BorderRadius.circular(AppRadii.card), borderSide: BorderSide.none),
                  ),
                ),
                if (_error != null) ...[
                  const SizedBox(height: 10),
                  Text(_error!, textAlign: TextAlign.center, style: AppText.caption(color: AppColors.danger)),
                ],
                const SizedBox(height: 18),
                SizedBox(
                  height: 52,
                  child: FilledButton(
                    style: FilledButton.styleFrom(
                      backgroundColor: AppColors.primary,
                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.card)),
                    ),
                    onPressed: _busy ? null : _verify,
                    child: _busy
                        ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.4, color: Colors.white))
                        : Text('Verify', style: AppText.body(color: Colors.white).copyWith(fontWeight: FontWeight.w700)),
                  ),
                ),
                const SizedBox(height: 14),
                TextButton(
                  onPressed: _cooldown > 0 || _busy ? null : _resend,
                  child: Text(
                    _cooldown > 0 ? 'Resend code in ${_cooldown}s' : 'Resend code',
                    style: AppText.body(color: _cooldown > 0 ? AppColors.textTertiary : AppColors.primary).copyWith(fontWeight: FontWeight.w600),
                  ),
                ),
                TextButton(
                  onPressed: _busy ? null : () => ref.read(sessionProvider.notifier).signOut(),
                  child: Text('Use a different account', style: AppText.caption(color: AppColors.textSecondary)),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
