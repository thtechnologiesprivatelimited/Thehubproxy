import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../core/session.dart';
import '../../core/pending_referral.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/buttons.dart';
import '../../widgets/glass.dart';
import 'msg91_service.dart';

enum _Method { email, phone }

class AuthScreen extends ConsumerStatefulWidget {
  const AuthScreen({super.key});

  @override
  ConsumerState<AuthScreen> createState() => _AuthScreenState();
}

class _AuthScreenState extends ConsumerState<AuthScreen> {
  final _email = TextEditingController();
  final _password = TextEditingController();
  final _name = TextEditingController();
  final _referral = TextEditingController();
  final _phone = TextEditingController();
  final _code = TextEditingController();

  _Method _method = _Method.email;
  bool _isRegister = false;
  bool _codeSent = false;
  bool _loading = false;
  bool _obscure = true;
  String? _error;

  // Phone OTP via the MSG91 hosted widget (backend verifies the access token).
  bool get _phoneAuthEnabled => true;

  // reqId from the MSG91 sendOTP, carried into verifyOTP.
  String? _reqId;

  // MSG91 access token from a SUCCESSFUL verifyOTP. MSG91 rejects a second verify
  // of the same OTP ("OTP already verified"), so if the backend token-exchange
  // then fails, re-tapping Verify must NOT re-verify — it reuses this token. This
  // is what prevents the "stuck on OTP screen after it says verified" trap.
  // Cleared whenever a new code is requested (send / resend / change number).
  String? _msg91Token;

  // Resend cooldown: "Resend OTP" stays disabled for this many seconds after a
  // code is sent, with a live countdown, to curb spam and aid delivery.
  static const _resendCooldownSeconds = 20;
  int _resendIn = 0;
  Timer? _resendTimer;

  /// Set when the user arrived via a referral LINK — the code is pre-filled and
  /// shown as a friendly banner instead of an empty field they must fill in.
  bool _fromReferralLink = false;

  @override
  void initState() {
    super.initState();
    // A referral link (byteboxapp.com/r/<CODE>, or the Play install-referrer
    // replay of it) stashes the code before this screen exists. Pick it up and
    // switch straight to Create-account: the whole promise of the link is that
    // the friend never types a code.
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      final code = await ref.read(pendingReferralProvider).read();
      if (!mounted || code == null || code.isEmpty) return;
      setState(() {
        _referral.text = code;
        _fromReferralLink = true;
        _isRegister = true;
        _method = _Method.email;
      });
    });
  }

  @override
  void dispose() {
    _email.dispose();
    _password.dispose();
    _name.dispose();
    _referral.dispose();
    _phone.dispose();
    _code.dispose();
    _resendTimer?.cancel();
    super.dispose();
  }

  String _parseError(Object e) {
    if (e is Msg91Exception) return e.message;
    if (e is DioException) {
      final d = e.response?.data;
      if (d is Map && d['error'] is Map) {
        final msg = d['error']['message'] as String?;
        if (msg != null && msg.isNotEmpty) return msg;
      }
    }
    return 'Something went wrong. Please try again.';
  }

  Future<void> _run(Future<void> Function() action) async {
    if (_loading) return;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      await action();
    } catch (e) {
      if (mounted) setState(() => _error = _parseError(e));
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  void _apply(AuthResult result) {
    ref.read(sessionProvider.notifier).applyAuth(result);
  }

  /// Pragmatic email-format check (mirrors the server's regex).
  static final RegExp _emailRe = RegExp(r'^[^@\s]+@[^@\s]+\.[^@\s]+$');

  Future<void> _submitEmail() async {
    // Validate the signup form up front so the user gets a clear message before
    // any network call (the server enforces the same rules as a backstop).
    if (_isRegister) {
      if (!_emailRe.hasMatch(_email.text.trim())) {
        setState(() => _error = 'Enter a valid email address.');
        return;
      }
      if (_password.text.length < 8) {
        setState(() => _error = 'Password must be at least 8 characters.');
        return;
      }
    }
    await _run(() async {
      final api = ref.read(apiClientProvider);
      final email = _email.text.trim();
      final pw = _password.text;
      final result = _isRegister
          ? await api.register(email, pw, _name.text.trim(), referralCode: _referral.text.trim())
          : await api.login(email, pw);
      // The code is consumed exactly once: a later signup on this device must
      // not silently reuse a stale invite.
      if (_isRegister) await ref.read(pendingReferralProvider).clear();
      _apply(result);
    });
  }

  /// A valid Indian mobile number: exactly 10 digits starting 6–9 (TRAI mobile
  /// series). The field is fixed to +91 — no other country codes are accepted.
  static final RegExp _indianMobile = RegExp(r'^[6-9]\d{9}$');

  /// The 10-digit local number currently entered (digits only).
  String get _localNumber => _phone.text.replaceAll(RegExp(r'\D'), '');

  /// Whether the entry is a valid Indian mobile (drives Send-code enablement).
  bool get _phoneValid => _indianMobile.hasMatch(_localNumber);

  Future<void> _sendCode() => _run(() async {
        final local = _localNumber;
        if (!_indianMobile.hasMatch(local)) {
          throw Msg91Exception('Enter a valid 10-digit mobile number starting with 6–9.');
        }
        _msg91Token = null; // a fresh code invalidates any previously-verified token
        // Fixed +91 — MSG91 wants the MSISDN (country code + number, no '+').
        _reqId = await Msg91Service.sendOtp('91$local');
        if (mounted) setState(() => _codeSent = true);
        _startResendCooldown();
      });

  /// Starts (or restarts) the resend cooldown countdown.
  void _startResendCooldown() {
    _resendTimer?.cancel();
    if (mounted) setState(() => _resendIn = _resendCooldownSeconds);
    _resendTimer = Timer.periodic(const Duration(seconds: 1), (t) {
      if (!mounted) return t.cancel();
      setState(() => _resendIn -= 1);
      if (_resendIn <= 0) t.cancel();
    });
  }

  /// Re-sends the OTP (only once the cooldown has elapsed) and restarts it.
  Future<void> _resend() {
    if (_resendIn > 0 || _loading) return Future.value();
    return _run(() async {
      final reqId = _reqId;
      if (reqId == null) throw Msg91Exception('Please request a new code.');
      await Msg91Service.retryOtp(reqId);
      _msg91Token = null; // the resent code invalidates any previously-verified token
      _startResendCooldown();
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Code resent')));
      }
    });
  }

  Future<void> _verifyCode() => _run(() async {
        final reqId = _reqId;
        if (reqId == null) throw Msg91Exception('Please request a new code.');
        // Verify with MSG91 at most once — reuse the token if a prior backend
        // exchange failed, since re-verifying the same OTP errors as "already
        // verified" and would otherwise strand the user here.
        final accessToken =
            _msg91Token ??= await Msg91Service.verifyOtp(reqId: reqId, otp: _code.text.trim());
        final result = await ref.read(apiClientProvider).msg91Verify(accessToken);
        _apply(result);
      });

  void _switchMethod(_Method m) {
    if (m == _method) return;
    setState(() {
      _method = m;
      _error = null;
    });
  }

  @override
  Widget build(BuildContext context) {
    return AuroraBackground(
      child: Scaffold(
        backgroundColor: Colors.transparent,
        body: SafeArea(
          child: Center(
            child: SingleChildScrollView(
              padding: const EdgeInsets.fromLTRB(22, 28, 22, 36),
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 420),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    _brand(),
                    const SizedBox(height: 26),
                    GlassCard(
                      strong: true,
                      padding: const EdgeInsets.fromLTRB(22, 26, 22, 24),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          Text(
                            _headline(),
                            style: AppText.h2(),
                            textAlign: TextAlign.center,
                          ),
                          const SizedBox(height: 6),
                          Text(
                            'Free encrypted cloud backup',
                            style: AppText.body(color: AppColors.textSecondary),
                            textAlign: TextAlign.center,
                          ),
                          const SizedBox(height: 24),
                          if (_phoneAuthEnabled) ...[
                            _segmented(),
                            const SizedBox(height: 20),
                          ],
                          if (_method == _Method.email)
                            _emailForm()
                          else
                            _phoneForm(),
                          if (_error != null) ...[
                            const SizedBox(height: 14),
                            _errorBanner(_error!),
                          ],
                        ],
                      ),
                    ),
                    const SizedBox(height: 18),
                    _trustRow(),
                  ],
                )
                    .animate()
                    .fadeIn(duration: AppDur.entrance)
                    .slideY(begin: 0.05, curve: Curves.easeOutCubic),
              ),
            ),
          ),
        ),
      ),
    );
  }

  String _headline() {
    if (_method == _Method.email && _isRegister) return 'Create your account';
    return 'Welcome to ByteBox';
  }

  Widget _brand() {
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Container(
          width: 64,
          height: 64,
          decoration: BoxDecoration(
            gradient: AppGradients.fab,
            borderRadius: BorderRadius.circular(18),
            boxShadow: [auroraGlow(AppColors.primary, opacity: 0.22, blur: 22)],
          ),
          child: const Icon(Icons.cloud_rounded,
              size: 34, color: AppColors.textOnAccent),
        ),
        const SizedBox(height: 14),
        Text('ByteBox', style: AppText.h1()),
      ],
    );
  }

  Widget _trustRow() {
    return Row(
      mainAxisAlignment: MainAxisAlignment.center,
      children: [
        Icon(Icons.lock_outline_rounded,
            size: 14, color: AppColors.textTertiary),
        const SizedBox(width: 6),
        Text(
          'Encrypted in transit & at rest  ·  Private',
          style: AppText.caption(color: AppColors.textTertiary),
        ),
      ],
    );
  }

  Widget _errorBanner(String message) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(
        color: AppColors.danger.withValues(alpha: 0.07),
        borderRadius: BorderRadius.circular(AppRadii.chip),
        border: Border.all(color: AppColors.danger.withValues(alpha: 0.22)),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(Icons.error_outline_rounded,
              size: 16, color: AppColors.danger),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              message,
              style: AppText.caption(color: AppColors.danger),
            ),
          ),
        ],
      ),
    );
  }

  Widget _segmented() {
    return Container(
      padding: const EdgeInsets.all(4),
      decoration: BoxDecoration(
        color: AppColors.canvas,
        borderRadius: BorderRadius.circular(AppRadii.button),
        border: Border.all(color: AppColors.borderSubtle, width: 1),
      ),
      child: Row(
        children: [
          _segTab('Email', _Method.email),
          _segTab('Phone', _Method.phone),
        ],
      ),
    );
  }

  Widget _segTab(String label, _Method m) {
    final selected = _method == m;
    return Expanded(
      child: GestureDetector(
        onTap: () => _switchMethod(m),
        behavior: HitTestBehavior.opaque,
        child: AnimatedContainer(
          duration: AppDur.standard,
          curve: Curves.easeOut,
          height: 40,
          alignment: Alignment.center,
          decoration: BoxDecoration(
            gradient: selected ? AppGradients.button : null,
            borderRadius: BorderRadius.circular(AppRadii.chip),
          ),
          child: Text(
            label,
            style: AppText.title(
              color: selected ? AppColors.textOnAccent : AppColors.textSecondary,
            ).copyWith(fontWeight: FontWeight.w600),
          ),
        ),
      ),
    );
  }

  Widget _emailForm() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (_isRegister) ...[
          _fieldLabel('Name'),
          _field(
            controller: _name,
            hint: 'Your display name',
            icon: Icons.person_outline_rounded,
            textInputAction: TextInputAction.next,
          ),
          const SizedBox(height: 14),
        ],
        _fieldLabel('Email'),
        _field(
          controller: _email,
          hint: 'you@example.com',
          icon: Icons.alternate_email_rounded,
          keyboardType: TextInputType.emailAddress,
          textInputAction: TextInputAction.next,
        ),
        const SizedBox(height: 14),
        _fieldLabel('Password'),
        _field(
          controller: _password,
          hint: 'Enter your password',
          icon: Icons.lock_outline_rounded,
          obscureText: _obscure,
          textInputAction: TextInputAction.done,
          onSubmitted: (_) => _submitEmail(),
          suffix: IconButton(
            onPressed: () => setState(() => _obscure = !_obscure),
            icon: Icon(
              _obscure
                  ? Icons.visibility_outlined
                  : Icons.visibility_off_outlined,
              size: 20,
              color: AppColors.textTertiary,
            ),
            splashRadius: 18,
          ),
        ),
        if (_isRegister) ...[
          const SizedBox(height: 14),
          if (_fromReferralLink)
            // Arrived via an invite link: celebrate it instead of showing an
            // empty field. The code is already applied.
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
              decoration: BoxDecoration(
                color: const Color(0xFFF59E0B).withValues(alpha: 0.10),
                borderRadius: BorderRadius.circular(AppRadii.card),
                border: Border.all(color: const Color(0xFFF59E0B).withValues(alpha: 0.3)),
              ),
              child: Row(
                children: [
                  const Icon(Icons.card_giftcard_rounded, color: Color(0xFFD97706), size: 20),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text('Invite applied',
                            style: AppText.body().copyWith(fontWeight: FontWeight.w700)),
                        Text('Code ${_referral.text} · bonus coins and storage on signup',
                            style: AppText.caption(color: AppColors.textSecondary)),
                      ],
                    ),
                  ),
                  TextButton(
                    onPressed: () => setState(() {
                      _fromReferralLink = false;
                      _referral.clear();
                    }),
                    child: Text('Remove', style: AppText.caption(color: AppColors.textTertiary)),
                  ),
                ],
              ),
            )
          else ...[
            _fieldLabel('Referral code (optional)'),
            _field(
              controller: _referral,
              hint: 'Enter a code to earn bonus coins',
              icon: Icons.card_giftcard_rounded,
              textInputAction: TextInputAction.done,
              onSubmitted: (_) => _submitEmail(),
            ),
          ],
        ],
        const SizedBox(height: 20),
        GradientButton(
          label: 'Continue',
          loading: _loading,
          onPressed: _loading ? null : _submitEmail,
        ),
        const SizedBox(height: 16),
        Center(
          child: GestureDetector(
            onTap: _loading
                ? null
                : () => setState(() {
                      _isRegister = !_isRegister;
                      _error = null;
                    }),
            behavior: HitTestBehavior.opaque,
            child: RichText(
              text: TextSpan(
                style: AppText.caption(color: AppColors.textSecondary),
                children: [
                  TextSpan(
                    text: _isRegister
                        ? 'Already have an account?  '
                        : 'New to ByteBox?  ',
                  ),
                  TextSpan(
                    text: _isRegister ? 'Sign in' : 'Create account',
                    style: AppText.caption(color: AppColors.primary)
                        .copyWith(fontWeight: FontWeight.w700),
                  ),
                ],
              ),
            ),
          ),
        ),
      ],
    );
  }

  Widget _phoneForm() {
    if (!_codeSent) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _fieldLabel('Phone number'),
          _field(
            controller: _phone,
            hint: '98765 43210',
            prefixText: '+91 ',
            icon: Icons.phone_outlined,
            keyboardType: TextInputType.phone,
            inputFormatters: [
              FilteringTextInputFormatter.digitsOnly,
              LengthLimitingTextInputFormatter(10), // 10-digit Indian local; +91 fixed
            ],
            textInputAction: TextInputAction.done,
            onChanged: (_) => setState(() {}), // refresh Send-code enablement
            onSubmitted: (_) => _sendCode(),
          ),
          const SizedBox(height: 20),
          GradientButton(
            label: 'Send code',
            icon: Icons.sms_outlined,
            loading: _loading,
            onPressed: (_loading || !_phoneValid) ? null : _sendCode,
          ),
        ],
      );
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          'Enter the 6-digit code sent to +91 $_localNumber',
          style: AppText.caption(),
        ),
        const SizedBox(height: 12),
        _field(
          controller: _code,
          hint: '••••••',
          icon: Icons.pin_outlined,
          keyboardType: TextInputType.number,
          textInputAction: TextInputAction.done,
          maxLength: 6,
          spacing: 6,
          inputFormatters: [
            FilteringTextInputFormatter.digitsOnly,
            LengthLimitingTextInputFormatter(6),
          ],
          onSubmitted: (_) => _verifyCode(),
        ),
        const SizedBox(height: 20),
        GradientButton(
          label: 'Verify',
          loading: _loading,
          onPressed: _loading ? null : _verifyCode,
        ),
        const SizedBox(height: 16),
        // Resend OTP — disabled with a live countdown until the cooldown elapses.
        Center(
          child: _resendIn > 0
              ? Text(
                  'Resend OTP in ${_resendIn}s',
                  style: AppText.caption(color: AppColors.textTertiary),
                )
              : GestureDetector(
                  onTap: _loading ? null : _resend,
                  behavior: HitTestBehavior.opaque,
                  child: Text(
                    'Resend OTP',
                    style: AppText.caption(color: AppColors.primary).copyWith(fontWeight: FontWeight.w700),
                  ),
                ),
        ),
        const SizedBox(height: 12),
        Center(
          child: GestureDetector(
            onTap: _loading
                ? null
                : () {
                    _resendTimer?.cancel();
                    setState(() {
                      _codeSent = false;
                      _code.clear();
                      _reqId = null;
                      _msg91Token = null;
                      _resendIn = 0;
                      _error = null;
                    });
                  },
            behavior: HitTestBehavior.opaque,
            child: Text(
              'Change number',
              style: AppText.caption(color: AppColors.textSecondary)
                  .copyWith(fontWeight: FontWeight.w700),
            ),
          ),
        ),
      ],
    );
  }

  Widget _fieldLabel(String text) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(2, 0, 0, 7),
      child: Text(
        text,
        style: AppText.caption(color: AppColors.textSecondary)
            .copyWith(fontWeight: FontWeight.w600),
      ),
    );
  }

  Widget _field({
    required TextEditingController controller,
    required String hint,
    required IconData icon,
    TextInputType? keyboardType,
    bool obscureText = false,
    TextInputAction? textInputAction,
    ValueChanged<String>? onSubmitted,
    ValueChanged<String>? onChanged,
    int? maxLength,
    double spacing = 0,
    List<TextInputFormatter>? inputFormatters,
    Widget? suffix,
    String? prefixText,
  }) {
    OutlineInputBorder border(Color color, {double width = 1}) =>
        OutlineInputBorder(
          borderRadius: BorderRadius.circular(AppRadii.button),
          borderSide: BorderSide(color: color, width: width),
        );

    return TextField(
      controller: controller,
      enabled: !_loading,
      obscureText: obscureText,
      keyboardType: keyboardType,
      textInputAction: textInputAction,
      onSubmitted: onSubmitted,
      onChanged: onChanged,
      maxLength: maxLength,
      inputFormatters: inputFormatters,
      cursorColor: AppColors.primary,
      style: AppText.body().copyWith(letterSpacing: spacing),
      decoration: InputDecoration(
        counterText: '',
        isDense: true,
        filled: true,
        fillColor: AppColors.surface,
        prefixIcon: Icon(icon, size: 20, color: AppColors.textTertiary),
        prefixText: prefixText,
        prefixStyle: AppText.body(),
        suffixIcon: suffix,
        hintText: hint,
        hintStyle: AppText.body(color: AppColors.textTertiary),
        contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 16),
        enabledBorder: border(AppColors.borderGlass),
        disabledBorder: border(AppColors.borderSubtle),
        focusedBorder: border(AppColors.primary, width: 1.6),
        border: border(AppColors.borderGlass),
      ),
    );
  }
}
