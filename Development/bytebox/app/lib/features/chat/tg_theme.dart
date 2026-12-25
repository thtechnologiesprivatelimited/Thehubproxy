// Telegram-iOS visual language for ByteBox's chat + channel surfaces.
//
// Colors are sampled from the reference design; geometry follows Telegram's
// iOS client. This is an original Flutter implementation of that familiar
// look — the wallpaper motif below is our own, not Telegram's artwork.
import 'package:cached_network_image/cached_network_image.dart';
import 'dart:io';
import 'dart:ui' show ImageFilter;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../theme/brightness.dart';
import 'chat_patterns.dart';
import 'chat_wallpaper.dart';

class Tg {
  static bool get _d => AppBrightness.dark;

  // ── Wallpaper (light blue, or a near-black night wallpaper) ────────────
  static Color get wallpaperTop => _d ? const Color(0xFF0F1419) : const Color(0xFFCBD7E4);
  static Color get wallpaperBottom => _d ? const Color(0xFF151D25) : const Color(0xFFB6C5D6);
  static const doodle = Color(0x14FFFFFF); // faint white motif reads on both

  // ── Message bubbles ────────────────────────────────────────────────────
  //
  // Both bubbles are built from the WALLPAPER'S HUE, not from fixed colours.
  // Telegram's green outgoing bubble belongs to Telegram's blue wallpaper; on a
  // rose or sand background it reads as a leftover from another app.
  //
  // Hue and saturation come from the wallpaper; LIGHTNESS is pinned to a safe
  // band. That is the part that matters: lerping toward the wallpaper colour
  // directly would produce a near-black bubble on the Ink wallpaper, and
  // bubbleText is black in light mode — unreadable. Fixing lightness keeps the
  // contrast constant whatever wallpaper is chosen.
  static Color _bubble(double lightness, double maxSat) {
    final hsl = HSLColor.fromColor(WallpaperTint.base);
    return HSLColor.fromAHSL(1, hsl.hue, hsl.saturation.clamp(0.0, maxSat), lightness).toColor();
  }

  /// Pushes [want] away from the wallpaper's own lightness when the two are
  /// close enough for the bubble to dissolve into it.
  ///
  /// A fixed lightness cannot hold: the bubbles borrow the wallpaper's hue, so
  /// on a wallpaper that happens to sit at the same lightness the bubble stops
  /// being a surface and becomes the background in a different shape — which is
  /// exactly what the mint wallpaper did to the outgoing bubble at 0.86.
  ///
  /// Direction follows the text — light mode paints black on bubbles so they
  /// move lighter, dark mode paints white so they move darker — but only while
  /// that direction has room. On a near-white wallpaper there is no "lighter":
  /// clamping at the ceiling leaves the bubble a hundredth away from the
  /// background, which is the bug this was written to prevent. When the
  /// preferred side runs out, go the other way.
  static double _clearOf(double want, {double gap = 0.13}) {
    final wl = HSLColor.fromColor(WallpaperTint.base).lightness;
    if ((want - wl).abs() >= gap) return want;
    final up = wl + gap, down = wl - gap;
    if (_d) return down >= 0.02 ? down : up.clamp(0.02, 0.98);
    return up <= 0.98 ? up : down.clamp(0.02, 0.98);
  }

  /// Theirs: barely tinted, so it stays the most legible surface on screen.
  static Color get incoming => _d ? _bubble(_clearOf(0.16), 0.30) : _bubble(_clearOf(0.97), 0.14);

  /// Mine: separated from the wallpaper by lightness AND from theirs by
  /// saturation. Lightness alone cannot do both jobs — once the outgoing bubble
  /// is pushed clear of the background it lands next to the incoming one, and
  /// "mine" and "theirs" collapse into each other instead.
  static Color get outgoing => _d ? _bubble(_clearOf(0.30), 0.45) : _bubble(_clearOf(0.88), 0.68);
  static Color get bubbleText => _d ? const Color(0xFFFFFFFF) : const Color(0xFF000000);
  static Color get incomingTime => _d ? const Color(0xFF7D8B99) : const Color(0xFF8C8C90);
  // The timestamp and tick sat ON the old green bubble, so they were green too.
  // Left fixed they would clash with every wallpaper that is not green, so they
  // follow the same hue — darker, to stay readable against the outgoing bubble.
  // The tick's meaning is carried by its shape (one check vs two), not colour.
  static Color get outgoingTime => _d ? _bubble(0.72, 0.35) : _bubble(0.40, 0.55);
  static Color get tick => _d ? _bubble(0.78, 0.50) : _bubble(0.34, 0.70);
  static const senderNameFallback = Color(0xFFEB5757);

  // ── Nav bar / headers ──────────────────────────────────────────────────
  static Color get barBg => _d ? const Color(0xFF17212B) : const Color(0xFFF7F7F7);
  static Color get barHairline => _d ? const Color(0xFF0E1621) : const Color(0xFFC9C9CD);
  static Color get title => _d ? const Color(0xFFFFFFFF) : const Color(0xFF000000);
  static Color get subtitle => _d ? const Color(0xFF8A99A8) : const Color(0xFF8A8A8E);
  static Color get subtitleOnline => _d ? const Color(0xFF62A0EA) : const Color(0xFF3478F6);
  static Color get accent => _d ? const Color(0xFF62A0EA) : const Color(0xFF007AFF);

  // ── Composer ───────────────────────────────────────────────────────────
  static Color get fieldBg => _d ? const Color(0xFF17212B) : const Color(0xFFFFFFFF);
  static Color get fieldBorder => _d ? const Color(0xFF232E3A) : const Color(0xFFD6D7DB);
  static Color get placeholder => _d ? const Color(0xFF6B7B8A) : const Color(0xFFBABFC5);
  static Color get icon => _d ? const Color(0xFF7A8896) : const Color(0xFF8B9099);

  // ── Chats list ─────────────────────────────────────────────────────────
  static Color get listBg => _d ? const Color(0xFF0E1621) : const Color(0xFFFFFFFF);
  static Color get separator => _d ? const Color(0xFF1B2733) : const Color(0xFFE6E6EA);
  static Color get searchBg => _d ? const Color(0xFF182533) : const Color(0xFFE8E8EA);
  static Color get searchText => _d ? const Color(0xFF7A8896) : const Color(0xFF8A8A8E);
  static Color get sectionText => _d ? const Color(0xFF7A8896) : const Color(0xFF8A8A8E);
  static Color get muteGray => _d ? const Color(0xFF5A6672) : const Color(0xFFB8BEC6);
  static Color get badgeBlue => _d ? const Color(0xFF3E88D6) : const Color(0xFF3478F6);
  static Color get time => _d ? const Color(0xFF7A8896) : const Color(0xFF8A8A8E);
  static Color get message => _d ? const Color(0xFF7A8896) : const Color(0xFF8A8A8E);

  // ── Grouped settings (channel creation) ────────────────────────────────
  static Color get groupedBg => _d ? const Color(0xFF0E1621) : const Color(0xFFEFEFF4);
  static Color get cellBg => _d ? const Color(0xFF17212B) : const Color(0xFFFFFFFF);
  static Color get cellSeparator => _d ? const Color(0xFF232E3A) : const Color(0xFFD7D7DB);
  static Color get groupHeader => _d ? const Color(0xFF7A8896) : const Color(0xFF8A8A8E);
  static Color get groupFooter => _d ? const Color(0xFF7A8896) : const Color(0xFF8A8A8E);
  static Color get destructive => _d ? const Color(0xFFFF6B60) : const Color(0xFFFF3B30);

  /// Deterministic avatar gradient (Telegram tints avatars by identity).
  static const List<List<Color>> avatarGradients = [
    [Color(0xFFFF7E6B), Color(0xFFFF5E7E)], // red/pink
    [Color(0xFFFFB44C), Color(0xFFFF8A3C)], // orange
    [Color(0xFF7BC862), Color(0xFF49B86A)], // green
    [Color(0xFF6FD4D4), Color(0xFF36B6C2)], // cyan
    [Color(0xFF6E9BFF), Color(0xFF3E7DF2)], // blue
    [Color(0xFFB18CFF), Color(0xFF8A5BF0)], // purple
    [Color(0xFFFF8FB1), Color(0xFFF25E8E)], // rose
  ];

  static List<Color> avatarGradient(String seed) {
    var h = 0;
    for (final c in seed.codeUnits) {
      h = (h * 31 + c) & 0x7fffffff;
    }
    return avatarGradients[h % avatarGradients.length];
  }
}

/// iOS system font (SF Pro) so the chat surfaces read as native Telegram.
TextStyle tgText(
  double size, {
  FontWeight weight = FontWeight.w400,
  Color? color,
  double height = 1.28,
  double letterSpacing = -0.24,
}) =>
    TextStyle(
      fontFamily: 'CupertinoSystemText',
      fontSize: size,
      fontWeight: weight,
      color: color ?? Tg.bubbleText,
      height: height,
      letterSpacing: letterSpacing,
    );

/// The chat wallpaper: the user's selected fill with a faint, tiled motif over
/// it (our own shapes, evoking Telegram's patterned background without copying
/// its artwork).
///
/// One or two colours render as a linear gradient at the chosen rotation. Three
/// or four render as a freeform gradient — four soft radial stops that drift to
/// new anchors each time a message is sent, which is the effect Telegram is
/// known for. The drift is animated rather than cut so a send feels like the
/// background breathing, not a repaint.
class TgWallpaper extends ConsumerWidget {
  final Widget child;

  /// When set, this conversation's own wallpaper wins over the global one.
  /// Null means the global wallpaper, which is also what a chat with no
  /// override gets.
  final String? conversationId;
  const TgWallpaper({super.key, required this.child, this.conversationId});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final global = ref.watch(wallpaperControllerProvider);
    final overrides = ref.watch(chatWallpaperOverridesProvider);
    final paper = (conversationId == null ? null : overrides[conversationId]) ?? global;
    // Set before the subtree builds, so bubbles below read the wallpaper they
    // are actually sitting on — including a per-chat override.
    WallpaperTint.base = paper.colors.first;
    final phase = ref.watch(wallpaperPhaseProvider);
    return _WallpaperFill(
      paper: paper,
      phase: phase,
      child: CustomPaint(
        painter: PatternPainter(
          pattern: paper.pattern,
          intensity: paper.intensity,
          // First colour stands in for the fill: on a gradient it is the
          // dominant tone, and the ink only needs to know light from dark.
          base: paper.colors.first,
        ),
        child: child,
      ),
    );
  }
}

class _WallpaperFill extends StatelessWidget {
  final ChatWallpaper paper;
  final int phase;
  final Widget child;
  const _WallpaperFill({required this.paper, required this.phase, required this.child});

  @override
  Widget build(BuildContext context) {
    if (paper.isImage) {
      return Stack(fit: StackFit.expand, children: [
        // The fill stays underneath: it is what shows while the photo decodes,
        // and what remains if the file has gone.
        _fill(),
        Image.file(
          File(paper.imagePath!),
          fit: BoxFit.cover,
          // A wallpaper whose file was deleted from the gallery must degrade to
          // the colour fill, not to a broken-image glyph behind every message.
          errorBuilder: (_, _, _) => const SizedBox.shrink(),
          frameBuilder: (_, child, frame, wasSync) =>
              wasSync || frame != null ? child : const SizedBox.shrink(),
        ),
        if (paper.blur)
          BackdropFilter(
            filter: ImageFilter.blur(sigmaX: 18, sigmaY: 18),
            child: const SizedBox.expand(),
          ),
        // Photos are usually brighter than a chat needs at night; a scrim keeps
        // incoming bubbles legible without asking the user to pick a darker one.
        if (AppBrightness.dark) const ColoredBox(color: Color(0x66000000), child: SizedBox.expand()),
        child,
      ]);
    }
    return _fill(child: child);
  }

  Widget _fill({Widget? child}) {
    if (!paper.isFreeform) {
      final g = linearFor(paper.rotation);
      return DecoratedBox(
        decoration: BoxDecoration(
          gradient: LinearGradient(
            begin: g.begin,
            end: g.end,
            colors: paper.colors.length == 1 ? [paper.colors.first, paper.colors.first] : paper.colors,
          ),
        ),
        child: child ?? const SizedBox.expand(),
      );
    }
    // Freeform: one wide radial stop per colour, layered. Each is drawn to the
    // full canvas with a large radius so the stops blend into one another
    // instead of reading as four separate blobs.
    final anchors = freeformAnchors(phase);
    return TweenAnimationBuilder<double>(
      tween: Tween(begin: 0, end: phase.toDouble()),
      duration: const Duration(milliseconds: 900),
      curve: Curves.easeInOut,
      builder: (context, t, _) {
        final from = freeformAnchors(t.floor());
        final to = freeformAnchors(t.floor() + 1);
        final f = t - t.floor();
        return DecoratedBox(
          decoration: BoxDecoration(color: paper.colors.first),
          child: Stack(
            fit: StackFit.expand,
            children: [
              for (var i = 0; i < paper.colors.length && i < anchors.length; i++)
                DecoratedBox(
                  decoration: BoxDecoration(
                    gradient: RadialGradient(
                      center: Alignment.lerp(from[i], to[i], f)!,
                      radius: 1.1,
                      colors: [paper.colors[i], paper.colors[i].withValues(alpha: 0)],
                    ),
                  ),
                ),
              if (child != null) child,
            ],
          ),
        );
      },
    );
  }
}

/// A chat bubble with the signature Telegram tail on the sender's side.
class TgBubble extends StatelessWidget {
  final bool mine;
  final Widget child;
  final EdgeInsets padding;
  final double maxWidth;
  const TgBubble({
    super.key,
    required this.mine,
    required this.child,
    this.padding = const EdgeInsets.fromLTRB(11, 7, 11, 7),
    required this.maxWidth,
  });

  @override
  Widget build(BuildContext context) {
    return ConstrainedBox(
      constraints: BoxConstraints(maxWidth: maxWidth),
      child: CustomPaint(
        painter: _BubblePainter(mine: mine),
        child: Padding(
          // Leave room for the tail on the sender's side.
          padding: padding.add(EdgeInsets.only(left: mine ? 0 : 6, right: mine ? 6 : 0)),
          child: child,
        ),
      ),
    );
  }
}

class _BubblePainter extends CustomPainter {
  final bool mine;
  static const r = 16.0;
  _BubblePainter({required this.mine});

  @override
  void paint(Canvas canvas, Size size) {
    final w = size.width, h = size.height;
    final fill = Paint()..color = mine ? Tg.outgoing : Tg.incoming;
    final path = Path();
    if (mine) {
      // Tail at bottom-right.
      path.moveTo(r, 0);
      path.lineTo(w - r - 6, 0);
      path.arcToPoint(Offset(w - 6, r), radius: const Radius.circular(r));
      path.lineTo(w - 6, h - r);
      // tail hook
      path.cubicTo(w - 6, h - 4, w - 3, h, w, h);
      path.cubicTo(w - 8, h, w - 12, h - 2, w - 14, h - 5);
      path.lineTo(w - 14, h); // settle
      path.lineTo(r, h);
      path.arcToPoint(Offset(0, h - r), radius: const Radius.circular(r));
      path.lineTo(0, r);
      path.arcToPoint(Offset(r, 0), radius: const Radius.circular(r));
    } else {
      // Tail at bottom-left.
      path.moveTo(r + 6, 0);
      path.lineTo(w - r, 0);
      path.arcToPoint(Offset(w, r), radius: const Radius.circular(r));
      path.lineTo(w, h - r);
      path.arcToPoint(Offset(w - r, h), radius: const Radius.circular(r));
      path.lineTo(14, h);
      // tail hook
      path.cubicTo(12, h - 2, 8, h, 0, h);
      path.cubicTo(3, h, 6, h - 4, 6, h - r);
      path.lineTo(6, r);
      path.arcToPoint(Offset(r + 6, 0), radius: const Radius.circular(r));
    }
    path.close();
    // subtle shadow like Telegram bubbles
    canvas.drawShadow(path, const Color(0x33000000), 1.2, false);
    canvas.drawPath(path, fill);
  }

  @override
  bool shouldRepaint(covariant _BubblePainter oldDelegate) => oldDelegate.mine != mine;
}

/// A circular gradient avatar with an initial (Telegram-style identity tint).
class TgAvatar extends StatelessWidget {
  final String label;
  final double size;
  final bool isSaved;
  final IconData? icon;

  /// When set, shows this image (a user/group/channel photo), falling back to the
  /// identity-tinted initial while loading or on error. Lets every avatar in the
  /// app show the real photo just by passing a URL.
  final String? imageUrl;
  const TgAvatar({super.key, required this.label, this.size = 54, this.isSaved = false, this.icon, this.imageUrl});
  @override
  Widget build(BuildContext context) {
    final grad = Tg.avatarGradient(label);
    final fallback = Container(
      width: size,
      height: size,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        gradient: LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: grad),
      ),
      child: icon != null
          ? Icon(icon, color: Colors.white, size: size * 0.5)
          : Text(
              label.isNotEmpty ? label.characters.first.toUpperCase() : '?',
              style: TextStyle(color: Colors.white, fontSize: size * 0.42, fontWeight: FontWeight.w600),
            ),
    );
    if (imageUrl == null || imageUrl!.isEmpty) return fallback;
    return ClipOval(
      child: CachedNetworkImage(
        imageUrl: imageUrl!,
        width: size,
        height: size,
        fit: BoxFit.cover,
        placeholder: (_, _) => fallback,
        errorWidget: (_, _, _) => fallback,
      ),
    );
  }
}
