import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../theme/theme_controller.dart';
import '../chat/channel_create.dart' show TgGroup;
import '../chat/chat_wallpaper.dart';
import '../chat/wallpaper_picker.dart';
import '../chat/tg_theme.dart';

/// Appearance: chat wallpaper and Day/Night mode.
///
/// The screen exists because these settings were scattered — Day/Night lived in
/// Account next to password and devices, and the wallpaper was not settable at
/// all. It is also the surface the remaining look-and-feel work (fonts, text
/// size, app icon) lands on, so those tickets extend this file rather than each
/// inventing their own settings page.
class AppearanceScreen extends ConsumerStatefulWidget {
  const AppearanceScreen({super.key});

  @override
  ConsumerState<AppearanceScreen> createState() => _AppearanceScreenState();
}

class _AppearanceScreenState extends ConsumerState<AppearanceScreen> {
  @override
  Widget build(BuildContext context) {
    final dark = ref.watch(themeControllerProvider);
    final paper = ref.watch(wallpaperControllerProvider);
    return Scaffold(
      backgroundColor: Tg.groupedBg,
      appBar: AppBar(
        backgroundColor: Tg.barBg,
        title: Text('Appearance', style: tgText(17, color: Tg.title, weight: FontWeight.w600)),
      ),
      body: ListView(padding: const EdgeInsets.only(top: 14, bottom: 32), children: [
        _label('CHAT WALLPAPER'),
        // Shared with the per-chat screen so the two cannot drift.
        WallpaperPickerBody(
          paper: paper,
          onChanged: (p) => ref.read(wallpaperControllerProvider.notifier).set(p),
        ),
        _footnote('Wallpapers with three or more colours drift as you send messages.'),
        const SizedBox(height: 22),
        _label('THEME'),
        TgGroup(children: [
          SwitchListTile(
            value: dark,
            onChanged: (v) => ref.read(themeControllerProvider.notifier).set(v),
            activeThumbColor: Colors.white,
            activeTrackColor: Tg.accent,
            secondary: Icon(dark ? Icons.dark_mode_rounded : Icons.light_mode_rounded, color: Tg.accent),
            title: Text('Night Mode', style: tgText(16, color: Tg.title)),
          ),
        ]),
        _footnote('Night Mode is a manual switch — it does not follow the system setting.'),
      ]),
    );
  }

  Widget _label(String t) => Padding(
        padding: const EdgeInsets.fromLTRB(28, 0, 28, 8),
        child: Text(t, style: tgText(12.5, color: Tg.groupHeader, weight: FontWeight.w500)),
      );

  Widget _footnote(String t) => Padding(
        padding: const EdgeInsets.fromLTRB(28, 8, 28, 0),
        child: Text(t, style: tgText(13, color: Tg.subtitle)),
      );
}
