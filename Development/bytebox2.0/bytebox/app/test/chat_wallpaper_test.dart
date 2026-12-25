import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:bytebox_app/features/chat/chat_patterns.dart';
import 'package:bytebox_app/features/chat/chat_wallpaper.dart';

/// Locks the wallpaper fill model against Telegram's field rules, because the
/// whole point of matching them is that a later server sync is a rename rather
/// than a redesign. A rotation we accept but Telegram would reject, or a colour
/// list that silently grows past four, would only surface at that point.
void main() {
  group('round-trips through storage', () {
    test('a freeform wallpaper survives save + restore', () {
      const paper = ChatWallpaper(
        colors: [Color(0xFF112233), Color(0xFF445566), Color(0xFF778899), Color(0xFFAABBCC)],
        rotation: 90,
        intensity: 40,
      );
      final back = ChatWallpaper.fromJson(paper.toJson())!;
      expect(back.colors, paper.colors);
      expect(back.rotation, 90);
      expect(back.intensity, 40);
      expect(back.isFreeform, isTrue);
    });

    test('malformed input yields null rather than a blank wallpaper', () {
      // Null would fall back to the default; a ChatWallpaper with no colours
      // would render as an invisible gradient and look like a broken screen.
      expect(ChatWallpaper.fromJson({}), isNull);
      expect(ChatWallpaper.fromJson({'colors': []}), isNull);
      expect(ChatWallpaper.fromJson({'colors': 'blue'}), isNull);
    });
  });

  group("enforces Telegram's field rules", () {
    test('rotation snaps to the 45-degree grid', () {
      for (final (input, want) in const [(0, 0), (44, 0), (45, 45), (100, 90), (359, 315), (360, 0)]) {
        final p = ChatWallpaper.fromJson({'colors': [0xFF000000], 'rotation': input})!;
        expect(p.rotation, want, reason: 'rotation $input should snap to $want');
        expect(p.rotation % 45, 0);
      }
    });

    test('intensity is clamped to 0..100', () {
      int intensityOf(int v) => ChatWallpaper.fromJson({'colors': [0xFF000000], 'intensity': v})!.intensity;
      expect(intensityOf(-50), 0);
      expect(intensityOf(500), 100);
      expect(intensityOf(35), 35);
    });

    test('no more than four colours are kept', () {
      final p = ChatWallpaper.fromJson({
        'colors': [0xFF000001, 0xFF000002, 0xFF000003, 0xFF000004, 0xFF000005, 0xFF000006],
      })!;
      expect(p.colors.length, 4);
    });
  });

  group('freeform threshold', () {
    test('three or more colours animate, fewer do not', () {
      ChatWallpaper of(int n) =>
          ChatWallpaper(colors: List.generate(n, (i) => Color(0xFF000000 + i)));
      expect(of(1).isFreeform, isFalse);
      expect(of(2).isFreeform, isFalse);
      expect(of(3).isFreeform, isTrue);
      expect(of(4).isFreeform, isTrue);
    });
  });

  group('geometry', () {
    test('every phase yields four distinct anchors', () {
      for (var phase = 0; phase < 8; phase++) {
        final a = freeformAnchors(phase);
        expect(a.length, 4);
        expect(a.toSet().length, 4, reason: 'phase $phase produced a duplicate anchor');
      }
    });

    test('anchors rotate rather than reshuffle, so sends walk the colours around', () {
      final first = freeformAnchors(0);
      expect(freeformAnchors(1), [first[1], first[2], first[3], first[0]]);
      expect(freeformAnchors(4), first, reason: 'four sends should return to the start');
    });

    test('0 degrees is top-to-bottom, matching Telegram', () {
      final g = linearFor(0);
      expect(g.begin.y, lessThan(g.end.y));
      expect(g.begin.x, closeTo(0, 0.001));
    });

    test('180 degrees is bottom-to-top', () {
      final g = linearFor(180);
      expect(g.begin.y, greaterThan(g.end.y));
    });
  });

  test('every preset is legible: 1..4 colours, valid rotation', () {
    for (final entry in WallpaperPresets.all) {
      expect(entry.paper.colors, isNotEmpty, reason: '${entry.name} has no colours');
      expect(entry.paper.colors.length, lessThanOrEqualTo(4), reason: '${entry.name} has too many colours');
      expect(entry.paper.rotation % 45, 0, reason: '${entry.name} has an off-grid rotation');
      expect(entry.paper.intensity, inInclusiveRange(0, 100));
    }
  });

  group('patterns', () {
    test('a pattern round-trips by name', () {
      const paper = ChatWallpaper(colors: [Color(0xFF102030)], pattern: ChatPattern.waves);
      expect(ChatWallpaper.fromJson(paper.toJson())!.pattern, ChatPattern.waves);
    });

    test('an unknown pattern falls back instead of throwing', () {
      // A pattern removed in a later build must not brick a stored wallpaper.
      final p = ChatWallpaper.fromJson({'colors': [0xFF000000], 'pattern': 'holograms'})!;
      expect(p.pattern, ChatPattern.doodles);
      expect(ChatWallpaper.fromJson({'colors': [0xFF000000]})!.pattern, ChatPattern.doodles);
    });

    test('copyWith changes one field and keeps the rest', () {
      const paper = ChatWallpaper(colors: [Color(0xFF102030), Color(0xFF405060)],
          rotation: 90, intensity: 30, pattern: ChatPattern.rings);
      final next = paper.copyWith(intensity: 55);
      expect(next.intensity, 55);
      expect(next.pattern, ChatPattern.rings);
      expect(next.rotation, 90);
      expect(next.colors, paper.colors);
    });

    test('every pattern has a distinct label, so the picker is readable', () {
      final labels = ChatPattern.values.map((p) => p.label).toList();
      expect(labels.toSet().length, labels.length);
      expect(labels, everyElement(isNotEmpty));
    });
  });

  group('image wallpapers', () {
    const photo = ChatWallpaper(colors: [Color(0xFF102030)], imagePath: '/data/w.jpg', blur: true);

    test('an image wallpaper round-trips', () {
      final back = ChatWallpaper.fromJson(photo.toJson())!;
      expect(back.imagePath, '/data/w.jpg');
      expect(back.blur, isTrue);
      expect(back.isImage, isTrue);
    });

    test('a colour wallpaper is not an image', () {
      const fill = ChatWallpaper(colors: [Color(0xFF102030)]);
      expect(fill.isImage, isFalse);
      expect(fill.toJson().containsKey('image'), isFalse);
      expect(ChatWallpaper.fromJson(fill.toJson())!.imagePath, isNull);
    });

    test('an empty path is not treated as an image', () {
      // Otherwise the renderer would try to decode "" and show the fallback
      // forever, with no way back to the fill.
      expect(const ChatWallpaper(colors: [Color(0xFF102030)], imagePath: '').isImage, isFalse);
    });

    test('copyWith keeps the image unless clearImage says otherwise', () {
      // The distinction copyWith cannot express with null alone.
      expect(photo.copyWith(blur: false).imagePath, '/data/w.jpg');
      expect(photo.copyWith(clearImage: true).imagePath, isNull);
      expect(photo.copyWith(clearImage: true).isImage, isFalse);
    });
  });
}
