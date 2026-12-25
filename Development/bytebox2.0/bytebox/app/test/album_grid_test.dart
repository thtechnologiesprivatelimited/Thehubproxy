import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:bytebox_app/core/models.dart';
import 'package:bytebox_app/features/chat/album_grid.dart';

void main() {
  group('AlbumGrid.rowSizes', () {
    test('never drops a photo', () {
      // The invariant the "+N" overlay broke: an album that received 7 photos
      // drew 4 and hid 3 behind a number. Every tile must be laid out.
      for (var n = 1; n <= 40; n++) {
        expect(AlbumGrid.rowSizes(n).fold<int>(0, (a, b) => a + b), n,
            reason: 'album of $n lays out a different number of tiles');
      }
    });

    test('never leaves a tile alone on a row', () {
      // A single full-width tile under the album reads as a separate message.
      for (var n = 4; n <= 40; n++) {
        expect(AlbumGrid.rowSizes(n), everyElement(allOf(greaterThanOrEqualTo(2), lessThanOrEqualTo(3))),
            reason: 'album of $n produced a bad row');
      }
    });

    test('four photos go 2+2, not 3+1', () {
      expect(AlbumGrid.rowSizes(4), [2, 2]);
      expect(AlbumGrid.rowSizes(7), [3, 2, 2]);
    });
  });

  group('AlbumGrid rendering', () {
    Future<int> tilesFor(WidgetTester tester, int n) async {
      final atts = List.generate(
        n,
        (i) => Attachment(id: 'a$i', name: 'p$i.jpg', sizeBytes: 100, kind: FileKind.image),
      );
      await tester.pumpWidget(MaterialApp(
        home: Scaffold(
          body: AlbumGrid(
            attachments: atts,
            urlFor: (_) => '',
            headers: const {},
            maxWidth: 300,
          ),
        ),
      ));
      return tester.widgetList(find.byType(GestureDetector)).length;
    }

    testWidgets('draws a tile for every photo, with nothing hidden', (tester) async {
      // 7 photos used to draw 4 tiles, the last one a grey "+3" plate. Every
      // photo now gets its own tile.
      for (final n in [4, 5, 6, 7, 9, 12]) {
        expect(await tilesFor(tester, n), n, reason: 'album of $n drew the wrong number of tiles');
      }
    });

    testWidgets('no "+N" plate anywhere', (tester) async {
      await tilesFor(tester, 9);
      expect(find.textContaining('+'), findsNothing);
    });
  });
}
