import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/session.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/username_field.dart';

/// The identity fix shipped on this date. An account created before it is being
/// asked retroactively — it already had a working ByteBox and gets a "keep my
/// handle for now" escape hatch. A signup made after it is choosing up front,
/// so there is nothing to postpone and no skip is offered.
final DateTime _kIdentityFixDate = DateTime.utc(2026, 8, 8);

/// Shown once to any account still carrying an auto-assigned `@user_a3f9c2`
/// handle, so people appear as a name they chose instead of a generated one.
///
/// Saving PATCHes /v1/me and then refreshes the session user; RootGate reacts to
/// `username_is_auto` flipping false and routes on by itself — exactly like the
/// email verify screen. There is deliberately no push/pop here.
class ChooseUsernameScreen extends ConsumerStatefulWidget {
  /// Postpone the prompt. Null when this account may not skip (a brand-new
  /// signup). RootGate owns the flag, the same way it owns onboarding/consent.
  final VoidCallback? onSkip;

  const ChooseUsernameScreen({super.key, this.onSkip});

  @override
  ConsumerState<ChooseUsernameScreen> createState() => _ChooseUsernameScreenState();
}

class _ChooseUsernameScreenState extends ConsumerState<ChooseUsernameScreen> {
  final _name = TextEditingController();
  final _username = TextEditingController();

  /// The handle we suggested. While the username field still holds exactly
  /// this, typing a name keeps re-deriving it; the moment the user edits the
  /// handle themselves we stop touching it.
  String _suggestion = '';
  UsernameStatus _status = const UsernameStatus();
  bool _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    final user = ref.read(sessionProvider).user;
    final displayName = user?.displayName ?? '';
    // The migration set display_name to the generated handle. Showing that back
    // as "your name" would be nonsense — start empty and let the hint ask.
    _name.text = UsernameField.autoHandle.hasMatch(displayName) ? '' : displayName;
    final fromName = UsernameField.slugify(_name.text);
    _suggestion = fromName.isNotEmpty ? fromName : (user?.username ?? '');
    _username.text = _suggestion;
    _name.addListener(_onNameChanged);
  }

  @override
  void dispose() {
    _name.removeListener(_onNameChanged);
    _name.dispose();
    _username.dispose();
    super.dispose();
  }

  /// Keeps the handle tracking the name until the user claims the field.
  void _onNameChanged() {
    if (_username.text != _suggestion) return; // hand-edited — leave it alone
    final next = UsernameField.slugify(_name.text);
    if (next.isEmpty || next == _suggestion) return;
    _suggestion = next;
    // Outside setState: the field's own listener re-runs the availability check
    // and reports back through onStatus.
    _username.text = next;
  }

  /// Whether this account predates the change (and may therefore postpone).
  /// A missing created_at fails open — never trap someone on this screen.
  bool _canSkip(DateTime? createdAt) =>
      widget.onSkip != null && (createdAt == null || createdAt.isBefore(_kIdentityFixDate));

  /// Turns the server's validation codes into something a person can act on.
  String _messageFor(Object e, {required String name, required String username}) {
    if (e is DioException) {
      final data = e.response?.data;
      final code = (data is Map && data['error'] is Map) ? data['error']['code'] as String? : null;
      switch (code) {
        case 'invalid_username':
          return UsernameField.autoHandle.hasMatch(username)
              ? 'That format is reserved — pick something more personal.'
              : 'Usernames are 3–20 characters: a–z, 0–9 and underscore.';
        case 'username_taken':
          return 'That username is already taken. Try another one.';
        case 'invalid_display_name':
          return name.contains('@')
              ? 'Your name can\'t be an email address — other people can see it.'
              : 'Your name can\'t be a phone number — other people can see it.';
      }
    }
    return apiErrorMessage(e, fallback: 'Could not save. Please try again.');
  }

  Future<void> _submit() async {
    final name = _name.text.trim();
    final username = _status.value;
    if (name.isEmpty) {
      setState(() => _error = 'Enter the name you\'d like people to see.');
      return;
    }
    if (!_status.canSubmit) {
      setState(() => _error = 'Pick a username that\'s available.');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(apiClientProvider).updateProfile(displayName: name, username: username);
      // Pull the updated user (username_is_auto = false) so RootGate routes on.
      await ref.read(sessionProvider.notifier).refreshUser();
      // Normally this widget is already gone. If the refresh failed we're still
      // here, so drop the spinner and let them try again.
      if (mounted) setState(() => _busy = false);
    } catch (e) {
      if (mounted) {
        setState(() {
          _error = _messageFor(e, name: name, username: username);
          _busy = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final user = ref.watch(sessionProvider).user;
    final handle = user?.username ?? '';
    final canSkip = _canSkip(user?.createdAt);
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
                  child: Icon(Icons.alternate_email_rounded, size: 40, color: AppColors.primary),
                ),
                const SizedBox(height: 22),
                Text('Choose how you appear', textAlign: TextAlign.center, style: AppText.h1()),
                const SizedBox(height: 8),
                Text(
                  'ByteBox now shows a name and a @username instead of your phone number. '
                  'Pick yours — it\'s what friends see in chats, shares and stores.',
                  textAlign: TextAlign.center,
                  style: AppText.body(color: AppColors.textSecondary),
                ),
                const SizedBox(height: 26),
                Text('Your name', style: AppText.caption(color: AppColors.textSecondary)),
                const SizedBox(height: 6),
                TextField(
                  controller: _name,
                  autofocus: true,
                  maxLength: 60,
                  textCapitalization: TextCapitalization.words,
                  textInputAction: TextInputAction.next,
                  style: AppText.body(),
                  cursorColor: AppColors.primary,
                  onChanged: (_) {
                    if (_error != null) setState(() => _error = null);
                  },
                  decoration: InputDecoration(
                    counterText: '',
                    hintText: 'What should people call you?',
                    hintStyle: AppText.body(color: AppColors.textTertiary),
                    filled: true,
                    fillColor: AppColors.surface,
                    contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 16),
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(AppRadii.card),
                      borderSide: BorderSide.none,
                    ),
                  ),
                ),
                const SizedBox(height: 14),
                Text('Your username', style: AppText.caption(color: AppColors.textSecondary)),
                const SizedBox(height: 6),
                UsernameField(
                  controller: _username,
                  current: handle,
                  filled: true,
                  onSubmitted: _busy ? null : _submit,
                  onStatus: (s) {
                    if (mounted) setState(() => _status = s);
                  },
                ),
                const SizedBox(height: 8),
                Text(
                  'People can find you by your username. Your phone number stays private.',
                  style: AppText.caption(color: AppColors.textTertiary),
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
                    onPressed: _busy ? null : _submit,
                    child: _busy
                        ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.4, color: Colors.white))
                        : Text('Continue', style: AppText.body(color: Colors.white).copyWith(fontWeight: FontWeight.w700)),
                  ),
                ),
                if (canSkip)
                  TextButton(
                    onPressed: _busy ? null : widget.onSkip,
                    child: Text(
                      handle.isEmpty ? 'Not now' : 'Keep @$handle for now',
                      textAlign: TextAlign.center,
                      style: AppText.caption(color: AppColors.textSecondary),
                    ),
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
