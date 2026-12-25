import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';

import 'brightness.dart';
import 'tokens.dart';

/// Builds the app theme for the CURRENT [AppBrightness]. The tokens themselves
/// already resolve light/dark, so this only has to pick the matching Material
/// base + status-bar icon polarity.
ThemeData buildAuroraTheme() {
  final dark = AppBrightness.dark;
  final base = dark ? ThemeData.dark(useMaterial3: true) : ThemeData.light(useMaterial3: true);
  final scheme = dark
      ? ColorScheme.dark(
          primary: AppColors.primary,
          onPrimary: AppColors.textOnAccent,
          secondary: AppColors.accentTeal,
          surface: AppColors.surface,
          onSurface: AppColors.textPrimary,
          error: AppColors.danger,
        )
      : ColorScheme.light(
          primary: AppColors.primary,
          onPrimary: AppColors.textOnAccent,
          secondary: AppColors.accentTeal,
          surface: AppColors.surface,
          onSurface: AppColors.textPrimary,
          error: AppColors.danger,
        );

  return base.copyWith(
    scaffoldBackgroundColor: AppColors.canvas,
    colorScheme: scheme,
    textTheme: GoogleFonts.plusJakartaSansTextTheme(base.textTheme).apply(
      bodyColor: AppColors.textPrimary,
      displayColor: AppColors.textPrimary,
    ),
    splashColor: AppColors.primary.withValues(alpha: 0.06),
    highlightColor: AppColors.primary.withValues(alpha: 0.04),
    dividerColor: AppColors.divider,
    appBarTheme: AppBarTheme(
      backgroundColor: Colors.transparent,
      foregroundColor: AppColors.textPrimary,
      elevation: 0,
      scrolledUnderElevation: 0,
      systemOverlayStyle: SystemUiOverlayStyle(
        statusBarColor: Colors.transparent,
        // Icon polarity is the INVERSE of the surface behind them.
        statusBarIconBrightness: dark ? Brightness.light : Brightness.dark,
        statusBarBrightness: dark ? Brightness.dark : Brightness.light,
      ),
    ),
    snackBarTheme: SnackBarThemeData(
      backgroundColor: dark ? const Color(0xFF2A323C) : const Color(0xFF1A1D21),
      contentTextStyle: const TextStyle(color: Colors.white),
      behavior: SnackBarBehavior.floating,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
    ),
  );
}
