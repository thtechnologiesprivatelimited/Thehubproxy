import 'package:flutter/material.dart';

import 'brightness.dart';

/// CLOUD design tokens, in a LIGHT and a DARK value for every name.
///
/// Token NAMES are stable so every screen adapts by value, not by edit — each
/// one is a getter that resolves against [AppBrightness.dark], so the whole app
/// re-themes without touching call sites. (They used to be `static const`, which
/// is exactly why dark mode wasn't possible before: a const can't change at
/// runtime.)
class AppColors {
  static bool get _d => AppBrightness.dark;

  // Background layers
  static Color get canvas => _d ? const Color(0xFF0E1217) : const Color(0xFFF4F6FA);
  static Color get canvasTint => _d ? const Color(0xFF141A21) : const Color(0xFFFFFFFF);
  static Color get surface => _d ? const Color(0xFF171D25) : const Color(0xFFFFFFFF); // cards
  static Color get surfaceElevated => _d ? const Color(0xFF1C232C) : const Color(0xFFFFFFFF);
  static Color get surfacePressed => _d ? const Color(0xFF222A34) : const Color(0xFFEDF1F7);
  static const videoBlack = Color(0xFF000000); // video letterboxing is black in both

  // Surfaces (the old "glass" names, now flat fills)
  static Color get glassFill => _d ? const Color(0xFF171D25) : const Color(0xFFFFFFFF);
  static Color get glassFillStrong => _d ? const Color(0xFF1C232C) : const Color(0xFFFFFFFF);
  static Color get glassCore => _d ? const Color(0xFF171D25) : const Color(0xFFFFFFFF);
  static Color get navGlass => _d ? const Color(0xFF141A21) : const Color(0xFFFFFFFF);

  // Text
  static Color get textPrimary => _d ? const Color(0xFFE8EAED) : const Color(0xFF1A1D21);
  static Color get textSecondary => _d ? const Color(0xFF9AA4B2) : const Color(0xFF6B7280);
  static Color get textTertiary => _d ? const Color(0xFF6B7684) : const Color(0xFF9CA3AF);
  static const textOnAccent = Color(0xFFFFFFFF); // sits on the blue accent in both

  // Borders / hairlines
  static Color get borderSubtle => _d ? const Color(0xFF232A33) : const Color(0xFFE9ECF1);
  static Color get borderGlass => _d ? const Color(0xFF2A323C) : const Color(0xFFE5E7EB);
  static Color get innerHighlight => _d ? const Color(0x14FFFFFF) : const Color(0xFFFFFFFF);
  static Color get borderFocus => primary.withValues(alpha: 0.55);
  static Color get divider => _d ? const Color(0xFF232A33) : const Color(0xFFEDEFF3);

  // Accent (blue family; lifted a step in dark so it stays legible on near-black)
  static Color get accentViolet => _d ? const Color(0xFF2F6BEE) : const Color(0xFF1D4ED8);
  static Color get accentIndigo => primary;
  static Color get accentCyan => primary;
  static Color get accentTeal => _d ? const Color(0xFF60A5FA) : const Color(0xFF3B82F6);
  static Color get iconGlyph => primary;

  // The one true brand color
  static Color get primary => _d ? const Color(0xFF3B82F6) : const Color(0xFF2563EB);
  static Color get primaryDark => _d ? const Color(0xFF2563EB) : const Color(0xFF1D4ED8);
  static Color get bannerTint => _d ? const Color(0xFF16243B) : const Color(0xFFE8F0FE);

  // Semantic (brightened in dark for contrast against the near-black canvas)
  static Color get success => _d ? const Color(0xFF22C55E) : const Color(0xFF16A34A);
  static Color get warning => _d ? const Color(0xFFFBBF24) : const Color(0xFFF59E0B);
  static Color get danger => _d ? const Color(0xFFF87171) : const Color(0xFFEF4444);
  static Color get info => primary;
}

class AppGradients {
  /// The brand sweep (storage ring + accents).
  static LinearGradient get aurora => LinearGradient(
        begin: Alignment.topLeft,
        end: Alignment.bottomRight,
        colors: [AppColors.accentViolet, AppColors.accentIndigo, AppColors.accentCyan, AppColors.accentTeal],
        stops: const [0.0, 0.34, 0.66, 1.0],
      );

  /// Primary button / FAB fill — a subtle blue depth, near-flat.
  static LinearGradient get button => LinearGradient(
        begin: const Alignment(-0.6, -1),
        end: const Alignment(0.8, 1),
        colors: [AppBrightness.dark ? const Color(0xFF4D8DF7) : const Color(0xFF2F6BEE), AppColors.accentIndigo],
      );

  static LinearGradient get fab => LinearGradient(
        begin: Alignment.topLeft,
        end: Alignment.bottomRight,
        colors: [AppColors.accentTeal, AppColors.accentIndigo],
      );

  /// Tinted fill behind file-type glyphs.
  static LinearGradient get iconTile => LinearGradient(
        colors: [
          AppColors.primary.withValues(alpha: AppBrightness.dark ? 0.22 : 0.12),
          AppColors.accentTeal.withValues(alpha: AppBrightness.dark ? 0.18 : 0.10),
        ],
      );

  /// The page canvas — a whisper-soft top-down gradient, not a flat slab.
  static LinearGradient get canvasRadial => LinearGradient(
        begin: Alignment.topCenter,
        end: Alignment.bottomCenter,
        colors: [AppColors.canvasTint, AppColors.canvas],
        stops: const [0.0, 0.32],
      );
}

class AppRadii {
  static const card = 16.0;
  static const listRow = 14.0;
  static const sheet = 24.0;
  static const chip = 10.0;
  static const fab = 18.0;
  static const nav = 22.0;
  static const button = 14.0;
}

class AppDur {
  static const micro = Duration(milliseconds: 120);
  static const standard = Duration(milliseconds: 240);
  static const entrance = Duration(milliseconds: 360);
  static const ringFill = Duration(milliseconds: 1100);
  static const ambient = Duration(milliseconds: 2400);
}

/// Soft elevation shadow for cards. Dark mode leans on a deeper, blacker shadow
/// since a bluish tint reads as haze against a near-black canvas.
BoxShadow auroraGlow(Color color, {double opacity = 0.10, double blur = 20, double spread = 0, Offset offset = const Offset(0, 6)}) {
  final base = AppBrightness.dark ? const Color(0xFF000000) : const Color(0xFF1A2B5C);
  return BoxShadow(
    color: base.withValues(alpha: AppBrightness.dark ? opacity * 2.4 : opacity),
    blurRadius: blur,
    spreadRadius: spread,
    offset: offset,
  );
}

/// The standard card shadow.
BoxShadow get cardShadow => AppBrightness.dark
    ? const BoxShadow(color: Color(0x66000000), blurRadius: 18, spreadRadius: 0, offset: Offset(0, 6))
    : const BoxShadow(color: Color(0x14172A52), blurRadius: 18, spreadRadius: 0, offset: Offset(0, 6));
