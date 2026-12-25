import 'dart:math' as math;
import 'dart:ui';

import 'package:flutter/material.dart';

import '../theme/tokens.dart';
import '../theme/typography.dart';

/// The Aurora Storage Reactor — a sweep-gradient ring with a blurred neon
/// under-glow. The signature object of the whole app.
class StorageRingPainter extends CustomPainter {
  final double progress; // 0..1
  final double rotation; // radians
  final bool nearFull;
  StorageRingPainter(this.progress, this.rotation, this.nearFull);

  @override
  void paint(Canvas c, Size s) {
    final center = s.center(Offset.zero);
    final r = (s.width / 2) - 9;
    final rect = Rect.fromCircle(center: center, radius: r);
    const start = -math.pi / 2;
    const sweep = 2 * math.pi;

    // Track
    c.drawArc(
      rect,
      0,
      sweep,
      false,
      Paint()
        ..color = Colors.white.withValues(alpha: 0.07)
        ..style = PaintingStyle.stroke
        ..strokeWidth = 9
        ..strokeCap = StrokeCap.round,
    );

    final tail = nearFull ? AppColors.warning : AppColors.accentViolet;
    final shader = SweepGradient(
      startAngle: 0,
      endAngle: 2 * math.pi,
      colors: [AppColors.accentViolet, AppColors.accentIndigo, AppColors.accentCyan, AppColors.accentTeal, tail],
      transform: GradientRotation(-math.pi / 2 + rotation),
    ).createShader(rect);

    // Neon under-glow
    c.drawArc(
      rect,
      start,
      sweep * progress,
      false,
      Paint()
        ..shader = shader
        ..style = PaintingStyle.stroke
        ..strokeWidth = 9
        ..strokeCap = StrokeCap.round
        ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 6)
        ..color = Colors.white.withValues(alpha: 0.55),
    );

    // Sharp arc
    c.drawArc(
      rect,
      start,
      sweep * progress,
      false,
      Paint()
        ..shader = shader
        ..style = PaintingStyle.stroke
        ..strokeWidth = 9
        ..strokeCap = StrokeCap.round,
    );
  }

  @override
  bool shouldRepaint(StorageRingPainter o) => o.progress != progress || o.rotation != rotation || o.nearFull != nearFull;
}

/// The Storage Reactor widget: animated ring fill + idle rotation + a tabular
/// hero number with an aurora ShaderMask, over an inset glass core.
class StorageReactor extends StatefulWidget {
  final double progress;
  final String value; // e.g. "276"
  final String caption; // e.g. "GB free of 1 TB"
  final double size;
  final bool syncing;
  const StorageReactor({
    super.key,
    required this.progress,
    required this.value,
    required this.caption,
    this.size = 220,
    this.syncing = false,
  });

  @override
  State<StorageReactor> createState() => _StorageReactorState();
}

class _StorageReactorState extends State<StorageReactor> with SingleTickerProviderStateMixin {
  late final AnimationController _rot;

  @override
  void initState() {
    super.initState();
    _rot = AnimationController(vsync: this, duration: Duration(seconds: widget.syncing ? 3 : 9))..repeat();
  }

  @override
  void didUpdateWidget(StorageReactor old) {
    super.didUpdateWidget(old);
    if (old.syncing != widget.syncing) {
      _rot.duration = Duration(seconds: widget.syncing ? 3 : 9);
      _rot
        ..reset()
        ..repeat();
    }
  }

  @override
  void dispose() {
    _rot.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final disableMotion = MediaQuery.maybeOf(context)?.disableAnimations ?? false;
    return SizedBox(
      width: widget.size,
      height: widget.size,
      child: Stack(
        alignment: Alignment.center,
        children: [
          // Inset glass core
          ClipOval(
            child: BackdropFilter(
              filter: ImageFilter.blur(sigmaX: 12, sigmaY: 12),
              child: Container(width: widget.size - 44, height: widget.size - 44, color: AppColors.glassCore),
            ),
          ),
          AnimatedBuilder(
            animation: _rot,
            builder: (_, _) => TweenAnimationBuilder<double>(
              tween: Tween(begin: 0, end: widget.progress),
              duration: AppDur.ringFill,
              curve: Curves.easeOutQuart,
              builder: (_, fill, _) => CustomPaint(
                size: Size.square(widget.size),
                painter: StorageRingPainter(fill, disableMotion ? 0 : _rot.value * 2 * math.pi, fill > 0.8),
              ),
            ),
          ),
          Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              ShaderMask(
                shaderCallback: (rect) => AppGradients.aurora.createShader(rect),
                child: Text(widget.value, style: AppText.number(widget.size * 0.22, weight: FontWeight.w700, color: Colors.white)),
              ),
              const SizedBox(height: 2),
              Text(widget.caption, style: AppText.tabular(AppText.caption()), textAlign: TextAlign.center),
            ],
          ),
        ],
      ),
    );
  }
}
