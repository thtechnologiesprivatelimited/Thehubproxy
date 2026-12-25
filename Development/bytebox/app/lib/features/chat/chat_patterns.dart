import 'dart:math' as math;

import 'package:flutter/material.dart';

/// Chat wallpaper patterns, drawn procedurally rather than shipped as images.
///
/// Telegram delivers patterns as PNG/SVG assets from its servers. Drawing them
/// in code instead costs no download, no APK weight and no asset pipeline, and
/// stays sharp at any density — which matters because a wallpaper is drawn full
/// screen on everything from a 720p phone to a tablet. It also means a pattern
/// is a few lines of geometry rather than an artwork commission.
enum ChatPattern {
  none('None'),
  doodles('Doodles'),
  dots('Dots'),
  grid('Grid'),
  waves('Waves'),
  rings('Rings'),
  chevrons('Chevrons'),
  stars('Stars');

  final String label;
  const ChatPattern(this.label);

  static ChatPattern byName(String? n) =>
      ChatPattern.values.firstWhere((p) => p.name == n, orElse: () => ChatPattern.doodles);
}

/// Paints [pattern] over the wallpaper fill.
///
/// The ink colour is derived from the fill rather than fixed. Telegram solves
/// the light/dark problem by letting the user set a NEGATIVE intensity to
/// invert the pattern; deciding automatically from the fill's luminance gets the
/// same result without asking the user to understand what a negative intensity
/// means, and it stays correct when they switch wallpaper.
class PatternPainter extends CustomPainter {
  final ChatPattern pattern;

  /// 0–100, Telegram's `intensity`. 0 draws nothing.
  final int intensity;

  /// The fill underneath, used only to decide light-on-dark or dark-on-light.
  final Color base;

  const PatternPainter({required this.pattern, required this.intensity, required this.base});

  static const _cell = 52.0;

  @override
  void paint(Canvas canvas, Size size) {
    if (pattern == ChatPattern.none || intensity <= 0) return;
    // Capped below opaque so the motif never competes with the messages, but
    // high enough to actually read: at the old 0.22 ceiling the default setting
    // worked out to 0.03 alpha, which is invisible on a phone screen.
    final a = (intensity / 100.0).clamp(0.0, 1.0) * 0.40;
    final ink = base.computeLuminance() > 0.5 ? Colors.black : Colors.white;
    final p = Paint()
      ..color = ink.withValues(alpha: a)
      ..style = PaintingStyle.stroke
      ..strokeWidth = 2
      ..strokeCap = StrokeCap.round;

    switch (pattern) {
      case ChatPattern.none:
        return;
      case ChatPattern.doodles:
        _tiled(canvas, size, (c, r, col) {
          switch ((r * 3 + col) % 4) {
            case 0:
              _heart(c, p, 9);
            case 1:
              _star(c, p, 9);
            case 2:
              _bubble(c, p, 10);
            default:
              c.drawCircle(Offset.zero, 6, p);
          }
        });
      case ChatPattern.stars:
        _tiled(canvas, size, (c, r, col) => _star(c, p, (r + col).isEven ? 10 : 6));
      case ChatPattern.dots:
        final fill = Paint()..color = ink.withValues(alpha: a);
        _tiled(canvas, size, (c, r, col) => c.drawCircle(Offset.zero, (r + col).isEven ? 4 : 2.5, fill), cell: 34);
      case ChatPattern.rings:
        _tiled(canvas, size, (c, r, col) {
          c.drawCircle(Offset.zero, 12, p);
          if ((r + col).isEven) c.drawCircle(Offset.zero, 6, p);
        }, cell: 64);
      case ChatPattern.grid:
        // Drawn as continuous lines rather than per-tile segments so the strokes
        // meet exactly; tiling them leaves hairline gaps at the seams.
        for (var x = 0.0; x < size.width + _cell; x += _cell) {
          canvas.drawLine(Offset(x, 0), Offset(x, size.height), p);
        }
        for (var y = 0.0; y < size.height + _cell; y += _cell) {
          canvas.drawLine(Offset(0, y), Offset(size.width, y), p);
        }
      case ChatPattern.waves:
        const amp = 7.0, len = 46.0;
        for (var y = 0.0; y < size.height + 40; y += 40) {
          final path = Path()..moveTo(-len, y);
          for (var x = -len; x < size.width + len; x += len) {
            path.relativeQuadraticBezierTo(len / 4, -amp, len / 2, 0);
            path.relativeQuadraticBezierTo(len / 4, amp, len / 2, 0);
          }
          canvas.drawPath(path, p);
        }
      case ChatPattern.chevrons:
        const w = 30.0, h = 16.0;
        for (var y = 0.0; y < size.height + h * 2; y += h * 2) {
          for (var x = -w; x < size.width + w; x += w * 2) {
            final path = Path()
              ..moveTo(x, y + h)
              ..lineTo(x + w, y)
              ..lineTo(x + w * 2, y + h);
            canvas.drawPath(path, p);
          }
        }
    }
  }

  /// Walks a staggered grid, calling [draw] with the canvas translated to each
  /// cell. Staggering avoids the obvious lattice a square grid produces.
  void _tiled(Canvas canvas, Size size, void Function(Canvas, int r, int c) draw, {double cell = _cell}) {
    final cols = (size.width / cell).ceil() + 1;
    final rows = (size.height / cell).ceil() + 1;
    for (var r = 0; r < rows; r++) {
      for (var c = 0; c < cols; c++) {
        canvas.save();
        canvas.translate(c * cell + (r.isEven ? 0 : cell / 2) + 14, r * cell + 30);
        draw(canvas, r, c);
        canvas.restore();
      }
    }
  }

  void _heart(Canvas c, Paint p, double s) {
    final path = Path()..moveTo(0, s * 0.35);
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
    c.drawRRect(
      RRect.fromRectAndRadius(Rect.fromLTWH(-s, -s * 0.7, s * 2, s * 1.3), const Radius.circular(4)),
      p,
    );
  }

  @override
  bool shouldRepaint(covariant PatternPainter old) =>
      old.pattern != pattern || old.intensity != intensity || old.base != base;
}
