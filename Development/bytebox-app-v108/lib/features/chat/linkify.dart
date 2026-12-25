import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import 'tg_theme.dart';

// http(s):// URLs and bare www. URLs, stopping at the next whitespace.
final _urlRe = RegExp(r'((https?://|www\.)[^\s]+)', caseSensitive: false);

// Trailing punctuation that shouldn't be swallowed into the link (e.g. the
// period ending a sentence: "see https://a.com.").
const _trailPunct = '.,!?;:"\')]}>';

/// Splits [text] into inline spans, rendering any URLs as tappable links that
/// open in the external browser. Plain text uses [style]; links use the same
/// style in the Telegram accent colour, underlined.
///
/// Returned spans carry [TapGestureRecognizer]s created per build — the same
/// pattern flutter_linkify uses; fine for chat bubbles.
List<InlineSpan> linkifySpans(String text, TextStyle style) {
  final linkStyle = style.copyWith(
    color: Tg.accent,
    decoration: TextDecoration.underline,
    decorationColor: Tg.accent,
  );
  final spans = <InlineSpan>[];
  var idx = 0;
  for (final m in _urlRe.allMatches(text)) {
    if (m.start > idx) {
      spans.add(TextSpan(text: text.substring(idx, m.start), style: style));
    }
    var url = m.group(0)!;
    // Peel trailing punctuation back out into the plain-text tail.
    var tail = '';
    while (url.isNotEmpty && _trailPunct.contains(url[url.length - 1])) {
      tail = '${url[url.length - 1]}$tail';
      url = url.substring(0, url.length - 1);
    }
    final href = url.toLowerCase().startsWith('www.') ? 'https://$url' : url;
    spans.add(TextSpan(
      text: url,
      style: linkStyle,
      recognizer: TapGestureRecognizer()..onTap = () => _open(href),
    ));
    if (tail.isNotEmpty) spans.add(TextSpan(text: tail, style: style));
    idx = m.end;
  }
  if (idx < text.length) {
    spans.add(TextSpan(text: text.substring(idx), style: style));
  }
  return spans;
}

Future<void> _open(String href) async {
  final uri = Uri.tryParse(href);
  if (uri == null) return;
  try {
    await launchUrl(uri, mode: LaunchMode.externalApplication);
  } catch (_) {/* nothing to do — link just won't open */}
}
