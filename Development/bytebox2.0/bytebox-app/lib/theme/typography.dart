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

  static TextStyle display({Color color = AppColors.textPrimary}) => _jakarta(34, FontWeight.w700, -0.8, 40, color);
  static TextStyle h1({Color color = AppColors.textPrimary}) => _jakarta(26, FontWeight.w700, -0.5, 32, color);
  static TextStyle h2({Color color = AppColors.textPrimary}) => _jakarta(21, FontWeight.w600, -0.3, 28, color);
  static TextStyle title({Color color = AppColors.textPrimary}) => _jakarta(16, FontWeight.w600, -0.1, 22, color);
  static TextStyle body({Color color = AppColors.textPrimary}) => _jakarta(14, FontWeight.w500, 0, 20, color);
  static TextStyle caption({Color color = AppColors.textSecondary}) => _jakarta(12, FontWeight.w500, 0.2, 16, color);
  static TextStyle overline({Color color = AppColors.textSecondary}) => _jakarta(11, FontWeight.w600, 1.4, 14, color);

  /// Adds tabular figures to any style — for captions/labels that embed a
  /// changing number but aren't pure numerics (e.g. "1.2 GB · Jun 14").
  static TextStyle tabular(TextStyle s) => s.copyWith(fontFeatures: const [FontFeature.tabularFigures()]);

  /// Space Grotesk, tabular figures — sizes, counters, timecodes, percentages.
  static TextStyle number(double size, {FontWeight weight = FontWeight.w600, Color color = AppColors.textPrimary, double spacing = 0}) {
    return GoogleFonts.spaceGrotesk(
      fontSize: size,
      fontWeight: weight,
      letterSpacing: spacing,
      color: color,
      fontFeatures: const [FontFeature.tabularFigures()],
    );
  }
}
