import 'package:flutter/material.dart';

import '../theme/tokens.dart';
import '../theme/typography.dart';

/// The primary aurora-gradient button. Dark text on a bright gradient — the
/// high-contrast, expensive look. Press scales down, releases with a mild spring.
class GradientButton extends StatefulWidget {
  final String label;
  final VoidCallback? onPressed;
  final bool loading;
  final IconData? icon;
  final double height;

  const GradientButton({
    super.key,
    required this.label,
    required this.onPressed,
    this.loading = false,
    this.icon,
    this.height = 52,
  });

  @override
  State<GradientButton> createState() => _GradientButtonState();
}

class _GradientButtonState extends State<GradientButton> {
  bool _pressed = false;

  @override
  Widget build(BuildContext context) {
    final enabled = widget.onPressed != null && !widget.loading;
    return GestureDetector(
      onTapDown: enabled ? (_) => setState(() => _pressed = true) : null,
      onTapCancel: () => setState(() => _pressed = false),
      onTapUp: (_) => setState(() => _pressed = false),
      onTap: enabled ? widget.onPressed : null,
      child: AnimatedScale(
        scale: _pressed ? 0.94 : 1.0,
        duration: AppDur.micro,
        curve: Curves.easeOutBack,
        child: Container(
          height: widget.height,
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(AppRadii.button),
            gradient: enabled ? AppGradients.button : null,
            color: enabled ? null : AppColors.surfacePressed,
            border: Border.all(color: Colors.white.withValues(alpha: 0.10)),
            boxShadow: enabled ? [auroraGlow(AppColors.accentCyan)] : null,
          ),
          child: Center(
            child: widget.loading
                ? const SizedBox(
                    width: 20,
                    height: 20,
                    child: CircularProgressIndicator(strokeWidth: 2.2, color: AppColors.textOnAccent),
                  )
                : Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      if (widget.icon != null) ...[
                        Icon(widget.icon, size: 19, color: enabled ? AppColors.textOnAccent : AppColors.textTertiary),
                        const SizedBox(width: 9),
                      ],
                      Text(
                        widget.label,
                        style: AppText.title(color: enabled ? AppColors.textOnAccent : AppColors.textTertiary)
                            .copyWith(fontWeight: FontWeight.w700, letterSpacing: 0.2),
                      ),
                    ],
                  ),
          ),
        ),
      ),
    );
  }
}

/// Secondary glass button.
class GlassButton extends StatelessWidget {
  final String label;
  final VoidCallback? onPressed;
  final IconData? icon;
  final double height;
  const GlassButton({super.key, required this.label, required this.onPressed, this.icon, this.height = 52});

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      height: height,
      child: OutlinedButton(
        onPressed: onPressed,
        style: OutlinedButton.styleFrom(
          backgroundColor: AppColors.glassFill,
          side: BorderSide(color: AppColors.borderGlass),
          padding: const EdgeInsets.symmetric(horizontal: 12),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.button)),
        ),
        // scaleDown keeps long labels (e.g. "Manage Storage") on one line
        // inside a fixed/Expanded width instead of clipping.
        child: FittedBox(
          fit: BoxFit.scaleDown,
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (icon != null) ...[Icon(icon, size: 18, color: AppColors.textPrimary), const SizedBox(width: 8)],
              Text(label, style: AppText.title()),
            ],
          ),
        ),
      ),
    );
  }
}
