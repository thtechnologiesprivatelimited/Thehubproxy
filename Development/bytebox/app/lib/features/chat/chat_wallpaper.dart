import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path_provider/path_provider.dart';

import '../../core/api_client.dart';
import 'chat_patterns.dart';

/// A chat wallpaper, modelled on Telegram's `wallPaperSettings` "fill" type.
///
/// Fills are deliberately the whole of phase 1: one to four colours and a
/// rotation describe every wallpaper here, which means the entire feature is a
/// handful of integers. Nothing is downloaded, nothing is stored server-side,
/// and there is no asset pipeline to build — Telegram treats fill wallpapers as
/// client-only for exactly this reason. Patterns and custom images come later
/// and slot into the same object.
///
/// Field semantics follow Telegram's so a later server sync is a rename rather
/// than a redesign:
///   colors    1–4 entries. 3+ unlocks the freeform (animated) gradient.
///   rotation  0–359, snapped to 45° steps. Only used by the 1–2 colour form.
///   intensity 0–100, the pattern overlay strength.
@immutable
class ChatWallpaper {
  final List<Color> colors;
  final int rotation;
  final int intensity;
  final ChatPattern pattern;

  /// Absolute path to a photo the user chose, or null for a colour fill.
  ///
  /// Stored as a local path rather than uploaded. A wallpaper is a display
  /// preference, not content: uploading it would spend the user's storage quota
  /// and put a personal photo on the server to solve a problem they may not
  /// have. The cost is that it does not follow them to another device — syncing
  /// would reuse the existing upload path, and can be added without changing
  /// this shape.
  final String? imagePath;

  /// Telegram's `blur` flag. Softens a busy photo so message text stays
  /// readable, which is usually the difference between a photo wallpaper being
  /// usable and being a mistake.
  final bool blur;

  const ChatWallpaper({
    required this.colors,
    this.rotation = 45,
    this.intensity = 45,
    this.pattern = ChatPattern.doodles,
    this.imagePath,
    this.blur = false,
  });

  bool get isImage => imagePath != null && imagePath!.isNotEmpty;

  ChatWallpaper copyWith({
    List<Color>? colors,
    int? rotation,
    int? intensity,
    ChatPattern? pattern,
    String? imagePath,
    bool? blur,
    bool clearImage = false,
  }) =>
      ChatWallpaper(
        colors: colors ?? this.colors,
        rotation: rotation ?? this.rotation,
        intensity: intensity ?? this.intensity,
        pattern: pattern ?? this.pattern,
        // Explicit flag because copyWith cannot otherwise distinguish "leave
        // the image alone" from "remove it" — both arrive as null.
        imagePath: clearImage ? null : (imagePath ?? this.imagePath),
        blur: blur ?? this.blur,
      );

  /// Three or more colours are drawn as a freeform gradient, which is the form
  /// that animates. Two or fewer are a plain linear gradient.
  bool get isFreeform => colors.length >= 3;

  Map<String, dynamic> toJson() => {
        'colors': colors.map((c) => c.toARGB32()).toList(),
        'rotation': rotation,
        'intensity': intensity,
        'pattern': pattern.name,
        if (imagePath != null) 'image': imagePath,
        'blur': blur,
      };

  static ChatWallpaper? fromJson(Map<String, dynamic> j) {
    final raw = j['colors'];
    if (raw is! List || raw.isEmpty) return null;
    final colors = raw.whereType<num>().map((v) => Color(v.toInt())).take(4).toList();
    if (colors.isEmpty) return null;
    return ChatWallpaper(
      colors: colors,
      // Snap to Telegram's 45° grid rather than trusting stored input: an
      // arbitrary angle would render, but would not round-trip through any
      // future server that enforces the same rule.
      rotation: (((j['rotation'] as num?)?.toInt() ?? 45) ~/ 45 * 45) % 360,
      intensity: ((j['intensity'] as num?)?.toInt() ?? 45).clamp(0, 100),
      // An unknown name falls back to the default rather than throwing: a
      // pattern removed in a later build must not brick a stored wallpaper.
      pattern: ChatPattern.byName(j['pattern'] as String?),
      imagePath: j['image'] as String?,
      blur: (j['blur'] as bool?) ?? false,
    );
  }
}

/// The built-in set. Kept small and opinionated — a wall of swatches is harder
/// to choose from than eight good ones, and every entry here is legible behind
/// message bubbles in both light and dark mode, which is the only real
/// constraint on a chat background.
class WallpaperPresets {
  static const classic = ChatWallpaper(colors: [Color(0xFFCBD7E4), Color(0xFFB6C5D6)], rotation: 0);

  static const all = <({String name, ChatWallpaper paper})>[
    (name: 'Classic', paper: classic),
    (name: 'Dusk', paper: ChatWallpaper(colors: [Color(0xFF8EA5C8), Color(0xFFB9A3C9), Color(0xFFE0B2B2), Color(0xFF9FC0D8)])),
    (name: 'Mint', paper: ChatWallpaper(colors: [Color(0xFFB7E0C8), Color(0xFF9FD0C4), Color(0xFFCFE6C9), Color(0xFF8FC7B8)])),
    (name: 'Sand', paper: ChatWallpaper(colors: [Color(0xFFEBD9C0), Color(0xFFD9C3A5), Color(0xFFF0E2CC), Color(0xFFC9AE8E)])),
    (name: 'Rose', paper: ChatWallpaper(colors: [Color(0xFFF0C8D2), Color(0xFFD9A8BE), Color(0xFFF3D9DE), Color(0xFFC79BB4)])),
    (name: 'Ocean', paper: ChatWallpaper(colors: [Color(0xFF9FC6E0), Color(0xFF7FAFD0), Color(0xFFBFDCEC), Color(0xFF6E9CC0)])),
    (name: 'Slate', paper: ChatWallpaper(colors: [Color(0xFF3A4450), Color(0xFF2B333D), Color(0xFF48535F), Color(0xFF232A32)])),
    (name: 'Ink', paper: ChatWallpaper(colors: [Color(0xFF141A21), Color(0xFF1B232C), Color(0xFF0F141A), Color(0xFF222C36)])),
  ];
}

const _kWallpaperKey = 'bytebox.chat.wallpaper';

/// The selected wallpaper, persisted across launches.
///
/// Client-only by design (see [ChatWallpaper]); a fill costs a few integers, so
/// storing it locally avoids a round trip on every chat open. Global for now —
/// a per-chat override hangs off the same object when we add it.
class WallpaperController extends Notifier<ChatWallpaper> {
  @override
  ChatWallpaper build() {
    _restore();
    return WallpaperPresets.classic;
  }

  Future<void> _restore() async {
    try {
      final raw = await ref.read(secureStorageProvider).read(key: _kWallpaperKey);
      if (raw == null) return;
      final parsed = ChatWallpaper.fromJson(jsonDecode(raw) as Map<String, dynamic>);
      if (parsed != null) state = parsed;
    } catch (_) {/* first run, or unreadable — keep the default */}
  }

  Future<void> set(ChatWallpaper paper) async {
    state = paper;
    try {
      await ref.read(secureStorageProvider).write(key: _kWallpaperKey, value: jsonEncode(paper.toJson()));
    } catch (_) {/* best effort — the in-memory choice already applied */}
  }
}

final wallpaperControllerProvider =
    NotifierProvider<WallpaperController, ChatWallpaper>(WallpaperController.new);

const _kChatWallpaperPrefix = 'bytebox.chat.wallpaper.';

/// Per-conversation wallpaper overrides, keyed by conversation id.
///
/// Held as one map rather than a provider per chat so the chat screen can read
/// its override synchronously on first build — a wallpaper that arrives a frame
/// late shows the global one first and visibly swaps, which looks like a bug.
class ChatWallpaperOverrides extends Notifier<Map<String, ChatWallpaper>> {
  @override
  Map<String, ChatWallpaper> build() {
    _restore();
    return const {};
  }

  Future<void> _restore() async {
    try {
      final store = ref.read(secureStorageProvider);
      final all = await store.readAll();
      final out = <String, ChatWallpaper>{};
      for (final e in all.entries) {
        if (!e.key.startsWith(_kChatWallpaperPrefix)) continue;
        final parsed = ChatWallpaper.fromJson(jsonDecode(e.value) as Map<String, dynamic>);
        if (parsed != null) out[e.key.substring(_kChatWallpaperPrefix.length)] = parsed;
      }
      if (out.isNotEmpty) state = out;
    } catch (_) {/* unreadable — every chat falls back to the global wallpaper */}
  }

  ChatWallpaper? forChat(String convId) => state[convId];

  Future<void> set(String convId, ChatWallpaper? paper) async {
    final next = {...state};
    paper == null ? next.remove(convId) : next[convId] = paper;
    state = next;
    try {
      final store = ref.read(secureStorageProvider);
      final key = '$_kChatWallpaperPrefix$convId';
      paper == null ? await store.delete(key: key) : await store.write(key: key, value: jsonEncode(paper.toJson()));
    } catch (_) {/* best effort — the in-memory choice already applied */}
  }
}

final chatWallpaperOverridesProvider =
    NotifierProvider<ChatWallpaperOverrides, Map<String, ChatWallpaper>>(ChatWallpaperOverrides.new);

/// Bumped whenever a message is sent, to advance the freeform gradient.
///
/// Telegram shifts the background one step per sent message; that motion is the
/// single most recognisable thing about their wallpapers and it costs nothing
/// to reproduce, because the gradient is already being computed every frame.
class WallpaperPhase extends Notifier<int> {
  @override
  int build() => 0;
  void advance() => state = state + 1;
}

final wallpaperPhaseProvider = NotifierProvider<WallpaperPhase, int>(WallpaperPhase.new);

/// The four anchor points a freeform gradient interpolates between, expressed
/// in unit space. Each phase rotates the set by one position, so consecutive
/// sends walk the colours around the canvas instead of jumping.
List<Alignment> freeformAnchors(int phase) {
  const base = [
    Alignment(-0.7, -0.8),
    Alignment(0.8, -0.6),
    Alignment(0.7, 0.8),
    Alignment(-0.8, 0.6),
  ];
  final shift = phase % base.length;
  return [for (var i = 0; i < base.length; i++) base[(i + shift) % base.length]];
}

/// Rotation in degrees → the begin/end of a linear gradient. 0° is top-to-bottom
/// (Telegram's own convention), increasing clockwise.
({Alignment begin, Alignment end}) linearFor(int rotation) {
  final rad = (rotation % 360) * math.pi / 180.0;
  final dx = math.sin(rad), dy = math.cos(rad);
  return (begin: Alignment(-dx, -dy), end: Alignment(dx, dy));
}

/// A static swatch of a wallpaper, for pickers and previews. Shares the fill
/// maths with the live wallpaper so a preview can never disagree with what the
/// chat actually renders.
class WallpaperSwatch extends StatelessWidget {
  final ChatWallpaper paper;
  final double radius;
  const WallpaperSwatch({super.key, required this.paper, this.radius = 12});

  @override
  Widget build(BuildContext context) {
    final shape = BorderRadius.circular(radius);
    if (!paper.isFreeform) {
      final g = linearFor(paper.rotation);
      return DecoratedBox(
        decoration: BoxDecoration(
          borderRadius: shape,
          gradient: LinearGradient(
            begin: g.begin,
            end: g.end,
            colors: paper.colors.length == 1 ? [paper.colors.first, paper.colors.first] : paper.colors,
          ),
        ),
      );
    }
    final anchors = freeformAnchors(0);
    return ClipRRect(
      borderRadius: shape,
      child: DecoratedBox(
        decoration: BoxDecoration(color: paper.colors.first),
        child: Stack(fit: StackFit.expand, children: [
          for (var i = 0; i < paper.colors.length && i < anchors.length; i++)
            DecoratedBox(
              decoration: BoxDecoration(
                gradient: RadialGradient(
                  center: anchors[i],
                  radius: 1.1,
                  colors: [paper.colors[i], paper.colors[i].withValues(alpha: 0)],
                ),
              ),
            ),
        ]),
      ),
    );
  }
}

/// Copies a picked photo into the app's documents directory and returns the new
/// path.
///
/// The picker hands back a path in a cache directory, which Android is free to
/// purge at any time — a wallpaper that vanishes when the system reclaims space
/// would look like data loss. Copying it somewhere durable is what makes the
/// choice stick.
Future<String?> importWallpaperImage(String sourcePath) async {
  try {
    final dir = await getApplicationDocumentsDirectory();
    final ext = sourcePath.contains('.') ? sourcePath.split('.').last : 'jpg';
    // Timestamped so replacing the wallpaper never writes over a file the old
    // one may still be painting from mid-frame.
    final dest = File('${dir.path}/wallpaper_${DateTime.now().millisecondsSinceEpoch}.$ext');
    await File(sourcePath).copy(dest.path);
    // Sweep older imports; only the current wallpaper is ever needed.
    for (final f in dir.listSync()) {
      if (f is File && f.path.contains('/wallpaper_') && f.path != dest.path) {
        try {
          f.deleteSync();
        } catch (_) {/* best effort */}
      }
    }
    return dest.path;
  } catch (_) {
    return null;
  }
}

/// The colour the message bubbles tint themselves from.
///
/// A plain static rather than a provider because the Tg palette is a set of
/// static getters with no ref — the same reason AppBrightness carries the
/// light/dark flag. TgWallpaper keeps it in step with whatever wallpaper is
/// actually on screen, including a per-chat override.
class WallpaperTint {
  static Color base = WallpaperPresets.classic.colors.first;
}
