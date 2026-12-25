import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';

import '../theme/tokens.dart';

/// The lifted aurora FAB — the one element allowed an overshoot on release and
/// a slow idle shimmer light-sweep.
class AuroraFab extends StatefulWidget {
  final VoidCallback onTap;
  final IconData icon;
  const AuroraFab({super.key, required this.onTap, this.icon = Icons.add_rounded});

  @override
  State<AuroraFab> createState() => _AuroraFabState();
}

class _AuroraFabState extends State<AuroraFab> {
  bool _pressed = false;

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTapDown: (_) => setState(() => _pressed = true),
      onTapCancel: () => setState(() => _pressed = false),
      onTapUp: (_) => setState(() => _pressed = false),
      onTap: widget.onTap,
      child: AnimatedScale(
        scale: _pressed ? 0.92 : 1.0,
        duration: AppDur.micro,
        curve: Curves.easeOutBack,
        child: Container(
          width: 56,
          height: 56,
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(AppRadii.fab),
            gradient: AppGradients.fab,
            border: Border.all(color: Colors.white.withValues(alpha: 0.12)),
            boxShadow: [auroraGlow(AppColors.accentCyan, opacity: 0.40, blur: 24, spread: -4, offset: const Offset(0, 8))],
          ),
          child: Icon(widget.icon, color: AppColors.textOnAccent, size: 28),
        )
            .animate(onPlay: (c) => c.repeat())
            .shimmer(duration: 2600.ms, color: Colors.white.withValues(alpha: 0.10)),
      ),
    );
  }
}
