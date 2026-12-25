import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'chat_wallpaper.dart';
import 'tg_theme.dart';
import 'wallpaper_picker.dart';

/// Wallpaper for ONE conversation, overriding the global choice.
///
/// Telegram scopes wallpapers per chat for a reason worth keeping: a background
/// is also a cue about which conversation you are in, and people use a distinct
/// one for the chat they must not post to by mistake.
class ChatWallpaperScreen extends ConsumerWidget {
  final String conversationId;
  final String chatTitle;
  const ChatWallpaperScreen({super.key, required this.conversationId, required this.chatTitle});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final overrides = ref.watch(chatWallpaperOverridesProvider);
    final global = ref.watch(wallpaperControllerProvider);
    final override = overrides[conversationId];
    // Editing starts from whatever the chat currently shows, so the first tap
    // changes one thing rather than resetting everything to a default.
    final paper = override ?? global;

    return Scaffold(
      backgroundColor: Tg.groupedBg,
      appBar: AppBar(
        backgroundColor: Tg.barBg,
        title: Text('Chat Wallpaper', style: tgText(17, color: Tg.title, weight: FontWeight.w600)),
        actions: [
          if (override != null)
            TextButton(
              onPressed: () => ref.read(chatWallpaperOverridesProvider.notifier).set(conversationId, null),
              child: Text('Reset', style: tgText(15.5, color: Tg.accent, weight: FontWeight.w600)),
            ),
        ],
      ),
      body: ListView(padding: const EdgeInsets.only(top: 14, bottom: 32), children: [
        WallpaperPickerBody(
          paper: paper,
          onChanged: (p) => ref.read(chatWallpaperOverridesProvider.notifier).set(conversationId, p),
          header: Padding(
            padding: const EdgeInsets.fromLTRB(28, 0, 28, 12),
            child: Text(
              override == null
                  ? 'Using your default wallpaper. Choosing one here applies to $chatTitle only.'
                  : 'This wallpaper applies to $chatTitle only.',
              style: tgText(13.5, color: Tg.subtitle),
            ),
          ),
        ),
      ]),
    );
  }
}
