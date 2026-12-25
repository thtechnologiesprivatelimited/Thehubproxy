import 'package:flutter_test/flutter_test.dart';
import 'package:bytebox_app/core/env.dart';
import 'package:bytebox_app/features/chat/giphy.dart';

void main() {
  group('GiphyGif.fromJson', () {
    Map<String, dynamic> payload({Map<String, dynamic>? images}) => {
          'id': 'abc',
          'title': 'a cat',
          'images': images ??
              {
                'fixed_width_downsampled': {'url': 'https://g/small.gif', 'width': '200', 'height': '100'},
                'downsized_medium': {'url': 'https://g/full.gif', 'width': '480', 'height': '240'},
              },
        };

    test('takes the small render for the grid and the larger one for sending', () {
      final g = GiphyGif.fromJson(payload());
      expect(g.previewUrl, 'https://g/small.gif');
      expect(g.fullUrl, 'https://g/full.gif');
      expect(g.aspect, 2);
    });

    test('falls back to the preview when there is no full render', () {
      // Sending a small GIF beats refusing to send one.
      final g = GiphyGif.fromJson(payload(images: {
        'fixed_width_downsampled': {'url': 'https://g/small.gif', 'width': '100', 'height': '100'},
      }));
      expect(g.fullUrl, 'https://g/small.gif');
    });

    test('survives a response with no images at all', () {
      // GIPHY occasionally returns entries with renders missing; one bad row
      // must not take down the whole grid.
      final g = GiphyGif.fromJson({'id': 'x'});
      expect(g.previewUrl, isEmpty);
      expect(g.aspect, 1);
    });

    test('never divides by zero on a zero-height render', () {
      final g = GiphyGif.fromJson(payload(images: {
        'fixed_width_downsampled': {'url': 'https://g/s.gif', 'width': '100', 'height': '0'},
      }));
      expect(g.aspect, 1);
      expect(g.aspect.isFinite, isTrue);
    });
  });

  group('configuration', () {
    test('a build with no key reports itself as disabled', () {
      // No default key on purpose: one baked in would spend somebody else's
      // quota, so an unconfigured build hides the tab instead.
      expect(Env.giphyApiKey, isEmpty);
      expect(Env.giphyEnabled, isFalse);
    });

    test('searching without a key fails loudly rather than returning nothing', () async {
      // An empty list would be indistinguishable from "no results", and the
      // reader would blame their search terms for a missing API key.
      expect(() => Giphy().search('cats'), throwsA(isA<GiphyNotConfigured>()));
    });
  });
}
