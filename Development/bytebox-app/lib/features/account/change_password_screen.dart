import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/aurora_background.dart';
import '../../widgets/buttons.dart';
import '../../widgets/glass.dart';

class ChangePasswordScreen extends ConsumerStatefulWidget {
  const ChangePasswordScreen({super.key});

  @override
  ConsumerState<ChangePasswordScreen> createState() => _ChangePasswordScreenState();
}

class _ChangePasswordScreenState extends ConsumerState<ChangePasswordScreen> {
  final _current = TextEditingController();
  final _next = TextEditingController();
  final _confirm = TextEditingController();
  final Set<String> _revealed = {}; // which password fields are shown (by label)
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _current.dispose();
    _next.dispose();
    _confirm.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final messenger = ScaffoldMessenger.of(context);
    final nav = Navigator.of(context);
    if (_next.text.length < 8) {
      setState(() => _error = 'New password must be at least 8 characters.');
      return;
    }
    if (_next.text != _confirm.text) {
      setState(() => _error = 'New passwords do not match.');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(apiClientProvider).changePassword(_current.text, _next.text);
      messenger.showSnackBar(const SnackBar(content: Text('Password updated')));
      nav.pop();
    } on DioException catch (e) {
      final code = e.response?.statusCode;
      setState(() {
        _busy = false;
        _error = code == 401 ? 'Current password is incorrect.' : 'Could not update password.';
      });
    } catch (_) {
      setState(() {
        _busy = false;
        _error = 'Could not update password.';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    return AuroraScaffold(
      appBar: AppBar(title: Text('Change Password', style: AppText.title())),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(20, 16, 20, 40),
        children: [
          GlassCard(
            padding: const EdgeInsets.all(18),
            child: Column(
              children: [
                _field(_current, 'Current password'),
                const SizedBox(height: 14),
                _field(_next, 'New password'),
                const SizedBox(height: 14),
                _field(_confirm, 'Confirm new password'),
              ],
            ),
          ),
          if (_error != null) ...[
            const SizedBox(height: 14),
            Text(_error!, style: AppText.caption(color: AppColors.danger)),
          ],
          const SizedBox(height: 22),
          GradientButton(label: 'Update password', loading: _busy, onPressed: _busy ? null : _submit),
        ],
      ),
    );
  }

  Widget _field(TextEditingController c, String label) {
    final revealed = _revealed.contains(label);
    return TextField(
      controller: c,
      obscureText: !revealed,
      style: AppText.body(),
      cursorColor: AppColors.primary,
      decoration: InputDecoration(
        labelText: label,
        labelStyle: AppText.caption(),
        enabledBorder: const UnderlineInputBorder(borderSide: BorderSide(color: AppColors.borderSubtle)),
        focusedBorder: const UnderlineInputBorder(borderSide: BorderSide(color: AppColors.primary)),
        suffixIcon: IconButton(
          tooltip: revealed ? 'Hide' : 'Show',
          icon: Icon(revealed ? Icons.visibility_off_rounded : Icons.visibility_rounded, size: 20, color: AppColors.textSecondary),
          onPressed: () => setState(() => revealed ? _revealed.remove(label) : _revealed.add(label)),
        ),
      ),
    );
  }
}
