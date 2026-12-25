import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../theme/tokens.dart';
import '../theme/typography.dart';
import 'storage_ring.dart';

/// The Backup Pulse orb — concentric aurora rings breathing outward while a
/// backup runs; a steady success glow when everything is safe.
class BackupOrb extends StatefulWidget {
  final double progress; // 0..1
  final String centerValue; // "1,248 / 1,260"
  final String label;
  final bool active; // pulsing while syncing
  final bool complete;
  final double size;

  const BackupOrb({
    super.key,
    required this.progress,
    required this.centerValue,
    required this.label,
    this.active = false,
    this.complete = false,
    this.size = 220,
  });

  @override
  State<BackupOrb> createState() => _BackupOrbState();
}

class _BackupOrbState extends State<BackupOrb> with TickerProviderStateMixin {
  late final AnimationController _pulse;
  late final AnimationController _ring;

  @override
  void initState() {
    super.initState();
    _pulse = AnimationController(vsync: this, duration: AppDur.ambient)..repeat();
    _ring = AnimationController(vsync: this, duration: Duration(seconds: widget.active ? 3 : 9))..repeat();
  }

  @override
  void didUpdateWidget(BackupOrb old) {
    super.didUpdateWidget(old);
    if (old.active != widget.active) {
      _ring.duration = Duration(seconds: widget.active ? 3 : 9);
      _ring
        ..reset()
        ..repeat();
    }
  }

  @override
  void dispose() {
    _pulse.dispose();
    _ring.dispose();
    super.dispose();
  }

  Widget _pulseRing(double t) {
    return Transform.scale(
      scale: 1 + 1.2 * t,
      child: Opacity(
        opacity: 0.5 * (1 - t),
        child: Container(
          width: widget.size * 0.7,
          height: widget.size * 0.7,
          decoration: BoxDecoration(
            shape: BoxShape.circle,
            border: Border.all(color: AppColors.accentViolet.withValues(alpha: 0.6), width: 2),
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final disableMotion = MediaQuery.maybeOf(context)?.disableAnimations ?? false;
    final showPulse = widget.active && !disableMotion;

    return SizedBox(
      width: widget.size,
      height: widget.size,
      child: Stack(
        alignment: Alignment.center,
        children: [
          if (showPulse)
            AnimatedBuilder(
              animation: _pulse,
              builder: (_, _) {
                final t1 = _pulse.value;
                final t2 = (_pulse.value + 0.5) % 1.0;
                return Stack(alignment: Alignment.center, children: [_pulseRing(t1), _pulseRing(t2)]);
              },
            ),
          AnimatedBuilder(
            animation: _ring,
            builder: (_, _) => CustomPaint(
              size: Size.square(widget.size),
              painter: StorageRingPainter(widget.progress, disableMotion ? 0 : _ring.value * 2 * math.pi, false),
            ),
          ),
          Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (widget.complete)
                const Icon(Icons.check_circle_rounded, color: AppColors.success, size: 38)
              else
                Text(widget.centerValue, style: AppText.number(widget.size * 0.13, weight: FontWeight.w700)),
              const SizedBox(height: 6),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 24),
                child: Text(
                  widget.label,
                  textAlign: TextAlign.center,
                  style: AppText.tabular(AppText.body(color: widget.complete ? AppColors.success : AppColors.textSecondary)),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
