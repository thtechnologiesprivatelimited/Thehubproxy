import 'package:flutter_test/flutter_test.dart';
import 'package:bytebox_app/features/chat/emoji_text.dart';

void main() {
  group('isEmojiOnlyMessage', () {
    test('a few emoji on their own are a picture, not text', () {
      expect(isEmojiOnlyMessage('😀'), isTrue);
      expect(isEmojiOnlyMessage('😀😀'), isTrue);
      expect(isEmojiOnlyMessage('🎉 🔥 ✨'), isTrue);
      expect(isEmojiOnlyMessage('❤️'), isTrue);
      expect(isEmojiOnlyMessage('👍🏽'), isTrue);
    });

    test('multi-rune emoji count as one glyph', () {
      // A flag or a family is one picture spelled with several runes; counting
      // each would push it past the cap and render it as text.
      expect(isEmojiOnlyMessage('🇮🇳'), isTrue);
      expect(isEmojiOnlyMessage('👨‍👩‍👧'), isTrue);
      // Two families is two pictures. Counting each member would make it six
      // and push it past the cap — and a single family passing the cap anyway
      // is why the one-family case cannot detect that on its own.
      expect(isEmojiOnlyMessage('👨‍👩‍👧👨‍👩‍👧'), isTrue);
      expect(isEmojiOnlyMessage('🇮🇳🇬🇧🇫🇷'), isTrue);
      // Four flags is four pictures, so it stays text-sized.
      expect(isEmojiOnlyMessage('🇮🇳🇬🇧🇫🇷🇩🇪'), isFalse);
    });

    test('anything with words in it is text', () {
      // Rendering a sentence at 46pt is far worse than leaving an emoji small,
      // so everything unaccounted for falls back to text.
      expect(isEmojiOnlyMessage('hi 😀'), isFalse);
      expect(isEmojiOnlyMessage('😀 ok'), isFalse);
      expect(isEmojiOnlyMessage('100%'), isFalse);
      expect(isEmojiOnlyMessage('...'), isFalse);
      expect(isEmojiOnlyMessage('a'), isFalse);
    });

    test('nothing at all is not an emoji message', () {
      expect(isEmojiOnlyMessage(''), isFalse);
      expect(isEmojiOnlyMessage('   '), isFalse);
    });

    test('a long run stays at text size', () {
      // Past three, enlarging wraps a sentence-made-of-pictures across the
      // screen, so Telegram stops and so do we.
      expect(isEmojiOnlyMessage('😀😀😀😀'), isFalse);
      expect(isEmojiOnlyMessage('🎉🎉🎉🎉🎉🎉'), isFalse);
    });
  });
}
