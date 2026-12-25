import 'package:flutter/material.dart';

/// CLOUD LIGHT design tokens. A clean, familiar cloud-storage look: white cards
/// on a soft gray canvas, one confident blue accent, dark legible text. Token
/// NAMES are kept stable so every screen adapts by value, not by edit.
class AppColors {
  // Background layers
  static const canvas = Color(0xFFF4F6FA); // soft gray-blue page
  static const canvasTint = Color(0xFFFFFFFF);
  static const surface = Color(0xFFFFFFFF); // cards
  static const surfaceElevated = Color(0xFFFFFFFF);
  static const surfacePressed = Color(0xFFEDF1F7);
  static const videoBlack = Color(0xFF000000);

  // Surfaces (the old "glass" names, now flat light fills)
  static const glassFill = Color(0xFFFFFFFF);
  static const glassFillStrong = Color(0xFFFFFFFF);
  static const glassCore = Color(0xFFFFFFFF);
  static const navGlass = Color(0xFFFFFFFF);

  // Text
  static const textPrimary = Color(0xFF1A1D21);
  static const textSecondary = Color(0xFF6B7280);
  static const textTertiary = Color(0xFF9CA3AF);
  static const textOnAccent = Color(0xFFFFFFFF);

  // Borders / hairlines
  static const borderSubtle = Color(0xFFE9ECF1);
  static const borderGlass = Color(0xFFE5E7EB);
  static const innerHighlight = Color(0xFFFFFFFF);
  static final borderFocus = const Color(0xFF2563EB).withValues(alpha: 0.55);
  static const divider = Color(0xFFEDEFF3);

  // Accent (TeraBox-familiar blue family, mapped onto the old aurora names)
  static const accentViolet = Color(0xFF1D4ED8); // deep blue
  static const accentIndigo = Color(0xFF2563EB); // PRIMARY blue
  static const accentCyan = Color(0xFF2563EB); // primary blue (was cyan)
  static const accentTeal = Color(0xFF3B82F6); // light blue
  static const iconGlyph = Color(0xFF2563EB);

  // Convenience alias for the one true brand color
  static const primary = Color(0xFF2563EB);
  static const primaryDark = Color(0xFF1D4ED8);
  static const bannerTint = Color(0xFFE8F0FE); // light-blue info banner

  // Semantic
  static const success = Color(0xFF16A34A);
  static const warning = Color(0xFFF59E0B);
  static const danger = Color(0xFFEF4444);
  static const info = Color(0xFF2563EB);
}

class AppGradients {
  /// The brand sweep — now a confident blue (used on the storage ring + accents).
  static const aurora = LinearGradient(
    begin: Alignment.topLeft,
    end: Alignment.bottomRight,
    colors: [AppColors.accentViolet, AppColors.accentIndigo, AppColors.accentCyan, AppColors.accentTeal],
    stops: [0.0, 0.34, 0.66, 1.0],
  );

  /// Primary button / FAB fill — a subtle blue depth, near-flat like TeraBox.
  static const button = LinearGradient(
    begin: Alignment(-0.6, -1),
    end: Alignment(0.8, 1),
    colors: [Color(0xFF2F6BEE), AppColors.accentIndigo],
  );

  static const fab = LinearGradient(
    begin: Alignment.topLeft,
    end: Alignment.bottomRight,
    colors: [Color(0xFF3B82F6), AppColors.accentIndigo],
  );

  /// Light-blue fill behind file-type glyphs.
  static final iconTile = LinearGradient(
    colors: [
      const Color(0xFF2563EB).withValues(alpha: 0.12),
      const Color(0xFF3B82F6).withValues(alpha: 0.10),
    ],
  );

  /// The page canvas — a whisper-soft top-down light gradient, not a flat slab.
  static const canvasRadial = LinearGradient(
    begin: Alignment.topCenter,
    end: Alignment.bottomCenter,
    colors: [Color(0xFFFFFFFF), AppColors.canvas],
    stops: [0.0, 0.32],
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

/// Soft elevation shadow for cards on the light canvas (replaces the dark glow).
BoxShadow auroraGlow(Color color, {double opacity = 0.10, double blur = 20, double spread = 0, Offset offset = const Offset(0, 6)}) {
  return BoxShadow(color: const Color(0xFF1A2B5C).withValues(alpha: opacity), blurRadius: blur, spreadRadius: spread, offset: offset);
}

/// The standard card shadow (light, bluish, soft).
const cardShadow = BoxShadow(color: Color(0x14172A52), blurRadius: 18, spreadRadius: 0, offset: Offset(0, 6));
