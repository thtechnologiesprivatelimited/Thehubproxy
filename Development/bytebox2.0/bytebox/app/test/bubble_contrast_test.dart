import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:bytebox_app/features/chat/chat_wallpaper.dart';
import 'package:bytebox_app/features/chat/tg_theme.dart';

double _l(Color c) => HSLColor.fromColor(c).lightness;

void main() {
  group('bubbles stay separated from the wallpaper', () {
    // Bubble colours borrow the wallpaper's hue, so a wallpaper that happens to
    // sit at the bubble's own lightness turns the bubble into the background in
    // a different shape. That is what the mint wallpaper did to outgoing.
    const wallpapers = <String, Color>{
      'mint': Color(0xFF9FD8B8),
      'pale sky': Color(0xFFCBD7E4),
      'sand': Color(0xFFE8D9B0),
      'near white': Color(0xFFF4F4F6),
      'deep teal': Color(0xFF16544F),
      'rose': Color(0xFFE3A9B8),
      'ink': Color(0xFF11151A),
    };

    for (final entry in wallpapers.entries) {
      test('${entry.key} keeps both bubbles off the background', () {
        WallpaperTint.base = entry.value;
        final wall = _l(entry.value);
        for (final pair in {'incoming': Tg.incoming, 'outgoing': Tg.outgoing}.entries) {
          expect(
            (_l(pair.value) - wall).abs(),
            greaterThanOrEqualTo(0.12),
            reason: '${pair.key} sits on top of the ${entry.key} wallpaper',
          );
        }
      });
    }

    test('mine and theirs stay tellable apart', () {
      // Pushing outgoing clear of the wallpaper lands it next to incoming, so
      // saturation carries the difference once lightness cannot.
      for (final w in [const Color(0xFF9FD8B8), const Color(0xFFCBD7E4), const Color(0xFFE3A9B8)]) {
        WallpaperTint.base = w;
        final a = HSLColor.fromColor(Tg.incoming);
        final b = HSLColor.fromColor(Tg.outgoing);
        final apart = (a.lightness - b.lightness).abs() + (a.saturation - b.saturation).abs();
        expect(apart, greaterThan(0.15), reason: 'incoming and outgoing collapsed together on $w');
      }
    });

    tearDownAll(() => WallpaperTint.base = WallpaperPresets.classic.colors.first);
  });
}
