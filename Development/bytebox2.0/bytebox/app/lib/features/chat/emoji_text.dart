/// True when a message is nothing but a few emoji — no words at all.
///
/// Such a message is a picture, not a sentence, and every messenger draws it
/// bare and enlarged rather than as text in a container. Telegram stops
/// enlarging past three: beyond that a run of emoji is a sentence made of
/// pictures, and blowing each one up wraps it across the screen.
///
/// Deliberately conservative — anything it cannot account for is treated as
/// text. Rendering a real sentence at 44pt is a much worse failure than
/// leaving one lone emoji at normal size.
bool isEmojiOnlyMessage(String s) {
  final t = s.trim();
  if (t.isEmpty) return false;
  var glyphs = 0;
  var regional = 0; // regional indicators come in pairs; a pair is one flag
  var joined = false; // the previous rune was a ZWJ, so this one continues it
  for (final r in t.runes) {
    // Space between emoji is spacing, not text. "🎉 🔥" is two pictures.
    if (r == 0x20 || r == 0x09 || r == 0x0A || r == 0x0D) {
      joined = false;
      continue;
    }
    if (r == 0x200D) {
      joined = true; // a family or a profession: still one picture
      continue;
    }
    if (r == 0xFE0E || r == 0xFE0F || r == 0x20E3) continue; // presentation selectors, keycap
    if (r >= 0x1F3FB && r <= 0x1F3FF) continue; // skin tone modifiers
    if (r >= 0x1F1E6 && r <= 0x1F1FF) {
      regional++;
      continue;
    }

    final isEmoji = (r >= 0x1F000 && r <= 0x1FAFF) || // pictographs, faces, symbols
        (r >= 0x2600 && r <= 0x27BF) || // misc symbols + dingbats
        (r >= 0x2B00 && r <= 0x2BFF) || // stars, arrows
        (r >= 0x2190 && r <= 0x21FF); // arrows
    if (!isEmoji) return false; // a letter, a digit, punctuation — this is text

    // A rune that continues a ZWJ sequence is part of the picture already
    // counted, not a second one.
    if (!joined) glyphs++;
    joined = false;
  }
  glyphs += (regional / 2).ceil();
  return glyphs > 0 && glyphs <= 3;
}
