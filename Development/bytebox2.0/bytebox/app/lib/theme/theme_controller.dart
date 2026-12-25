import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/api_client.dart';
import 'brightness.dart';

const _kThemeDark = 'bytebox.theme.dark';

/// The user's Light/Dark choice, persisted across launches.
///
/// A manual switch by design — it does NOT follow the system setting, so the
/// app looks the same until the user changes it here.
///
/// Because the design tokens read [AppBrightness] (a plain static) rather than
/// an InheritedWidget, this controller keeps that flag in lock-step with the
/// state and the app rebuilds its whole tree on change (see `main.dart`, which
/// keys MaterialApp on the flag).
class ThemeController extends Notifier<bool> {
  @override
  bool build() {
    _restore();
    return AppBrightness.dark;
  }

  Future<void> _restore() async {
    try {
      final v = await ref.read(secureStorageProvider).read(key: _kThemeDark);
      final dark = v == 'true';
      if (dark != AppBrightness.dark) {
        AppBrightness.dark = dark;
        state = dark;
      }
    } catch (_) {/* first run / storage unavailable → stay light */}
  }

  /// Flips to [dark] and persists it. Setting the static BEFORE the state so the
  /// rebuild triggered by `state =` already paints with the new palette.
  Future<void> set(bool dark) async {
    if (dark == state) return;
    AppBrightness.dark = dark;
    state = dark;
    try {
      await ref.read(secureStorageProvider).write(key: _kThemeDark, value: dark.toString());
    } catch (_) {/* best effort — the in-memory switch already applied */}
  }

  Future<void> toggle() => set(!state);
}

final themeControllerProvider = NotifierProvider<ThemeController, bool>(ThemeController.new);
