import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

import 'tokens.dart';

/// Type system. Plus Jakarta Sans for UI; Space Grotesk (tabular) for every
/// number that changes — the precision-instrument signature.
class AppText {
  static TextStyle _jakarta(double size, FontWeight weight, double spacing, double height, Color color) {
    return GoogleFonts.plusJakartaSans(
      fontSize: size,
      fontWeight: weight,
      letterSpacing: spacing,
      height: height / size,
      color: color,
    );
  }

  static TextStyle display({Color? color}) => _jakarta(34, FontWeight.w700, -0.8, 40, color ?? AppColors.textPrimary);
  static TextStyle h1({Color? color}) => _jakarta(26, FontWeight.w700, -0.5, 32, color ?? AppColors.textPrimary);
  static TextStyle h2({Color? color}) => _jakarta(21, FontWeight.w600, -0.3, 28, color ?? AppColors.textPrimary);
  static TextStyle title({Color? color}) => _jakarta(16, FontWeight.w600, -0.1, 22, color ?? AppColors.textPrimary);
  static TextStyle body({Color? color}) => _jakarta(14, FontWeight.w500, 0, 20, color ?? AppColors.textPrimary);
  static TextStyle caption({Color? color}) => _jakarta(12, FontWeight.w500, 0.2, 16, color ?? AppColors.textSecondary);
  static TextStyle overline({Color? color}) => _jakarta(11, FontWeight.w600, 1.4, 14, color ?? AppColors.textSecondary);

  /// Adds tabular figures to any style — for captions/labels that embed a
  /// changing number but aren't pure numerics (e.g. "1.2 GB · Jun 14").
  static TextStyle tabular(TextStyle s) => s.copyWith(fontFeatures: const [FontFeature.tabularFigures()]);

  /// Space Grotesk, tabular figures — sizes, counters, timecodes, percentages.
  static TextStyle number(double size, {FontWeight weight = FontWeight.w600, Color? color, double spacing = 0}) {
    return GoogleFonts.spaceGrotesk(
      fontSize: size,
      fontWeight: weight,
      letterSpacing: spacing,
      color: color ?? AppColors.textPrimary,
      fontFeatures: const [FontFeature.tabularFigures()],
    );
  }
}
