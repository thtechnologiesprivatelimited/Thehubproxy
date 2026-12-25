// Telegram-iOS visual language for ByteBox's chat + channel surfaces.
//
// Colors are sampled from the reference design; geometry follows Telegram's
// iOS client. This is an original Flutter implementation of that familiar
// look — the wallpaper motif below is our own, not Telegram's artwork.
import 'dart:math' as math;

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';

import '../../theme/brightness.dart';

class Tg {
  static bool get _d => AppBrightness.dark;

  // ── Wallpaper (light blue, or a near-black night wallpaper) ────────────
  static Color get wallpaperTop => _d ? const Color(0xFF0F1419) : const Color(0xFFCBD7E4);
  static Color get wallpaperBottom => _d ? const Color(0xFF151D25) : const Color(0xFFB6C5D6);
  static const doodle = Color(0x14FFFFFF); // faint white motif reads on both

  // ── Message bubbles ────────────────────────────────────────────────────
  static Color get incoming => _d ? const Color(0xFF1E2731) : const Color(0xFFFFFFFF);
  static Color get outgoing => _d ? const Color(0xFF2B5278) : const Color(0xFFE1FFC7);
  static Color get bubbleText => _d ? const Color(0xFFFFFFFF) : const Color(0xFF000000);
  static Color get incomingTime => _d ? const Color(0xFF7D8B99) : const Color(0xFF8C8C90);
  static Color get outgoingTime => _d ? const Color(0xFFA9C6E8) : const Color(0xFF5AA84E);
  static Color get tick => _d ? const Color(0xFF62C554) : const Color(0xFF26C004);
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

/// The light-blue chat wallpaper with a faint, tiled motif (our own shapes,
/// evoking Telegram's patterned background without copying its artwork).
class TgWallpaper extends StatelessWidget {
  final Widget child;
  const TgWallpaper({super.key, required this.child});
  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          colors: [Tg.wallpaperTop, Tg.wallpaperBottom],
        ),
      ),
      child: CustomPaint(
        painter: _DoodlePainter(),
        child: child,
      ),
    );
  }
}

class _DoodlePainter extends CustomPainter {
  static const _cell = 52.0;
  @override
  void paint(Canvas canvas, Size size) {
    final p = Paint()
      ..color = Tg.doodle
      ..style = PaintingStyle.stroke
      ..strokeWidth = 2
      ..strokeCap = StrokeCap.round;
    final cols = (size.width / _cell).ceil() + 1;
    final rows = (size.height / _cell).ceil() + 1;
    for (var r = 0; r < rows; r++) {
      for (var c = 0; c < cols; c++) {
        final dx = c * _cell + (r.isEven ? 0 : _cell / 2);
        final dy = r * _cell;
        // Rotate through a few simple motifs by index, deterministic.
        final motif = (r * 3 + c) % 4;
        canvas.save();
        canvas.translate(dx + 14, dy + 30);
        switch (motif) {
          case 0:
            _heart(canvas, p, 9);
          case 1:
            _star(canvas, p, 9);
          case 2:
            _bubble(canvas, p, 10);
          case 3:
            canvas.drawCircle(Offset.zero, 6, p);
        }
        canvas.restore();
      }
    }
  }

  void _heart(Canvas c, Paint p, double s) {
    final path = Path();
    path.moveTo(0, s * 0.35);
    path.cubicTo(-s, -s * 0.5, -s * 0.5, -s, 0, -s * 0.25);
    path.cubicTo(s * 0.5, -s, s, -s * 0.5, 0, s * 0.35);
    c.drawPath(path, p);
  }

  void _star(Canvas c, Paint p, double s) {
    final path = Path();
    for (var i = 0; i < 5; i++) {
      final a = -math.pi / 2 + i * 2 * math.pi / 5;
      final pt = Offset(math.cos(a) * s, math.sin(a) * s);
      i == 0 ? path.moveTo(pt.dx, pt.dy) : path.lineTo(pt.dx, pt.dy);
      final a2 = a + math.pi / 5;
      path.lineTo(math.cos(a2) * s * 0.45, math.sin(a2) * s * 0.45);
    }
    path.close();
    c.drawPath(path, p);
  }

  void _bubble(Canvas c, Paint p, double s) {
    final rect = RRect.fromRectAndRadius(
      Rect.fromLTWH(-s, -s * 0.7, s * 2, s * 1.3),
      const Radius.circular(4),
    );
    c.drawRRect(rect, p);
  }

  @override
  bool shouldRepaint(covariant CustomPainter oldDelegate) => false;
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
