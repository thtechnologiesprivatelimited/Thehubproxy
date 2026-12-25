import 'package:flutter/material.dart';

import '../theme/tokens.dart';
import '../theme/typography.dart';

/// The primary surface: a clean white card with a hairline border and a soft,
/// bluish elevation shadow. (Name kept from the old glass system; now flat.)
class GlassCard extends StatefulWidget {
  final Widget child;
  final EdgeInsetsGeometry padding;
  final double radius;
  final double blur; // retained for API compatibility; unused on light theme
  final bool strong;
  final VoidCallback? onTap;
  final Color? glowColor;

  const GlassCard({
    super.key,
    required this.child,
    this.padding = const EdgeInsets.all(16),
    this.radius = AppRadii.card,
    this.blur = 24,
    this.strong = false,
    this.onTap,
    this.glowColor,
  });

  @override
  State<GlassCard> createState() => _GlassCardState();
}

class _GlassCardState extends State<GlassCard> {
  bool _pressed = false;

  @override
  Widget build(BuildContext context) {
    final card = Container(
      padding: widget.padding,
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(widget.radius),
        border: Border.all(color: AppColors.borderSubtle, width: 1),
        boxShadow: const [cardShadow],
      ),
      child: widget.child,
    );

    if (widget.onTap == null) return card;
    return GestureDetector(
      onTapDown: (_) => setState(() => _pressed = true),
      onTapCancel: () => setState(() => _pressed = false),
      onTapUp: (_) => setState(() => _pressed = false),
      onTap: widget.onTap,
      child: AnimatedScale(
        scale: _pressed ? 0.98 : 1.0,
        duration: AppDur.micro,
        curve: Curves.easeOut,
        child: card,
      ),
    );
  }
}

/// A lighter-weight surface for dense lists: white, hairline border, no shadow.
class SolidCard extends StatelessWidget {
  final Widget child;
  final EdgeInsetsGeometry padding;
  final double radius;
  final VoidCallback? onTap;
  const SolidCard({super.key, required this.child, this.padding = const EdgeInsets.all(16), this.radius = AppRadii.listRow, this.onTap});

  @override
  Widget build(BuildContext context) {
    final card = Container(
      padding: padding,
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(radius),
        border: Border.all(color: AppColors.borderSubtle, width: 1),
      ),
      child: child,
    );
    if (onTap == null) return card;
    return Material(
      color: Colors.transparent,
      child: InkWell(borderRadius: BorderRadius.circular(radius), onTap: onTap, child: card),
    );
  }
}

/// A rounded tile holding a file-type glyph: light-blue fill, blue glyph.
class AuroraIconTile extends StatelessWidget {
  final IconData icon;
  final double size;
  final double iconSize;
  const AuroraIconTile({super.key, required this.icon, this.size = 42, this.iconSize = 20});

  @override
  Widget build(BuildContext context) {
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(size * 0.27),
        gradient: AppGradients.iconTile,
        border: Border.all(color: const Color(0xFF2563EB).withValues(alpha: 0.10)),
      ),
      child: Icon(icon, color: AppColors.iconGlyph, size: iconSize),
    );
  }
}

/// Uppercase section eyebrow.
class SectionEyebrow extends StatelessWidget {
  final String label;
  final EdgeInsetsGeometry padding;
  const SectionEyebrow(this.label, {super.key, this.padding = const EdgeInsets.fromLTRB(4, 0, 4, 10)});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: padding,
      child: Text(label.toUpperCase(), style: AppText.overline()),
    );
  }
}
