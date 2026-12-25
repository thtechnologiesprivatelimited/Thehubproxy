import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/api_client.dart';
import '../theme/tokens.dart';
import '../theme/typography.dart';

/// The live state of a [UsernameField], handed to the parent on every change so
/// it can enable/disable its own Save / Continue button.
class UsernameStatus {
  /// The normalised (trimmed, lowercased) handle currently typed.
  final String value;

  /// A check is in flight — treat as "not yet submittable".
  final bool checking;

  /// The server says this handle is free (and valid) for this account.
  final bool available;

  /// Human-readable line shown under the field. Null while there is nothing to
  /// say (e.g. the field still holds the user's current handle).
  final String? message;

  const UsernameStatus({
    this.value = '',
    this.checking = false,
    this.available = false,
    this.message,
  });

  /// Safe to submit: a valid, confirmed-free handle with no check in flight.
  bool get canSubmit => available && !checking && value.isNotEmpty;
}

/// The one username input in the app: format rules, a 400 ms debounce, a
/// monotonic race guard so a slow reply can't overwrite a newer one, and the
/// live "available / taken" line.
///
/// Extracted from the account screen's username dialog so the dialog and the
/// first-run "choose a username" screen share a single implementation — two
/// copies of this logic drifted apart the moment the server added reserved
/// handles.
///
/// The caller owns (and disposes) [controller]; that lets a host screen seed a
/// suggested handle as the user types their name.
class UsernameField extends ConsumerStatefulWidget {
  final TextEditingController controller;

  /// The handle already on the account. Typing it back reads as "unchanged":
  /// no check is fired and the parent's button stays disabled.
  final String current;

  /// Called whenever validity/availability changes (never during build).
  final ValueChanged<UsernameStatus> onStatus;

  /// Filled, rounded box (full-screen use) instead of the dialog's underline.
  final bool filled;
  final bool autofocus;
  final VoidCallback? onSubmitted;

  const UsernameField({
    super.key,
    required this.controller,
    required this.current,
    required this.onStatus,
    this.filled = false,
    this.autofocus = false,
    this.onSubmitted,
  });

  /// The format the server enforces. Public so screens can pre-slugify a
  /// suggestion against the same rule.
  static final RegExp pattern = RegExp(r'^[a-z0-9_]{3,20}$');

  /// The auto-assigned `user_a3f9c2` shape. The server refuses to let anyone
  /// claim one by hand, so we never suggest or accept it either.
  static final RegExp autoHandle = RegExp(r'^user_[0-9a-f]{8}$');

  /// Best-effort handle suggestion from a display name: lowercase, non-word
  /// characters collapsed to '_', trimmed to the 3–20 window. Returns '' when
  /// nothing usable survives.
  static String slugify(String name) {
    var s = name.toLowerCase().replaceAll(RegExp(r'[^a-z0-9]+'), '_');
    s = s.replaceAll(RegExp(r'_+'), '_').replaceAll(RegExp(r'^_+|_+$'), '');
    if (s.length > 20) s = s.substring(0, 20);
    return s.length >= 3 ? s : '';
  }

  @override
  ConsumerState<UsernameField> createState() => _UsernameFieldState();
}

class _UsernameFieldState extends ConsumerState<UsernameField> {
  Timer? _debounce;
  String? _status;
  bool _available = false;
  bool _checking = false;

  /// Monotonic request id: only the newest check may write state.
  int _seq = 0;

  @override
  void initState() {
    super.initState();
    widget.controller.addListener(_onChanged);
    // Publish the opening state after the first frame — never during build.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _publish();
    });
  }

  @override
  void didUpdateWidget(UsernameField old) {
    super.didUpdateWidget(old);
    if (old.controller != widget.controller) {
      old.controller.removeListener(_onChanged);
      widget.controller.addListener(_onChanged);
    }
  }

  @override
  void dispose() {
    _debounce?.cancel();
    widget.controller.removeListener(_onChanged);
    super.dispose();
  }

  String get _value => widget.controller.text.trim().toLowerCase();

  void _publish() => widget.onStatus(UsernameStatus(
        value: _value,
        checking: _checking,
        available: _available,
        message: _status,
      ));

  void _onChanged() {
    final v = _value;
    _debounce?.cancel();
    if (v == widget.current.toLowerCase()) {
      setState(() {
        _status = null;
        _available = false;
        _checking = false;
      });
      _publish();
      return;
    }
    if (!UsernameField.pattern.hasMatch(v)) {
      setState(() {
        _status = '3–20 chars: a–z, 0–9, underscore';
        _available = false;
        _checking = false;
      });
      _publish();
      return;
    }
    setState(() {
      _checking = true;
      _available = false;
      _status = 'Checking…';
    });
    _publish();
    final my = ++_seq;
    _debounce = Timer(const Duration(milliseconds: 400), () async {
      try {
        final r = await ref.read(apiClientProvider).checkUsername(v);
        if (!mounted || my != _seq) return;
        setState(() {
          _checking = false;
          _available = r.available;
          _status = r.available ? 'Username available' : (r.reason ?? 'Username already taken');
        });
        _publish();
      } catch (_) {
        if (!mounted || my != _seq) return;
        setState(() {
          _checking = false;
          _available = false;
          _status = 'Could not check availability';
        });
        _publish();
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final statusColor = _available
        ? AppColors.success
        : (_checking ? AppColors.textSecondary : AppColors.danger);
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        TextField(
          controller: widget.controller,
          autofocus: widget.autofocus,
          autocorrect: false,
          enableSuggestions: false,
          style: AppText.body(),
          cursorColor: AppColors.primary,
          textInputAction: TextInputAction.done,
          onSubmitted: widget.onSubmitted == null ? null : (_) => widget.onSubmitted!(),
          inputFormatters: [
            FilteringTextInputFormatter.allow(RegExp(r'[a-zA-Z0-9_]')),
            LengthLimitingTextInputFormatter(20),
          ],
          decoration: widget.filled
              ? InputDecoration(
                  prefixText: '@',
                  prefixStyle: AppText.body(color: AppColors.textSecondary),
                  hintText: 'username',
                  hintStyle: AppText.body(color: AppColors.textTertiary),
                  filled: true,
                  fillColor: AppColors.surface,
                  contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 16),
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(AppRadii.card),
                    borderSide: BorderSide.none,
                  ),
                )
              : const InputDecoration(prefixText: '@', hintText: 'username'),
        ),
        if (_status != null) ...[
          const SizedBox(height: 10),
          Row(
            children: [
              Icon(
                _available
                    ? Icons.check_circle_rounded
                    : (_checking ? Icons.hourglass_empty_rounded : Icons.error_outline_rounded),
                size: 15,
                color: statusColor,
              ),
              const SizedBox(width: 6),
              Expanded(child: Text(_status!, style: AppText.caption(color: statusColor))),
            ],
          ),
        ],
      ],
    );
  }
}
