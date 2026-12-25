import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import 'tg_theme.dart';

/// Do two timestamps fall on the same calendar day, in the reader's zone?
bool tgSameDay(DateTime a, DateTime b) => a.year == b.year && a.month == b.month && a.day == b.day;

/// "Today", "Yesterday", "July 21", "July 21, 2024".
///
/// The year is dropped inside the current year because it is noise on the
/// overwhelming majority of separators, and only earns its place once a
/// conversation is old enough for the year to be genuinely ambiguous.
String tgDayLabel(DateTime d) {
  final now = DateTime.now();
  if (tgSameDay(d, now)) return 'Today';
  if (tgSameDay(d, now.subtract(const Duration(days: 1)))) return 'Yesterday';
  return DateFormat(d.year == now.year ? 'MMMM d' : 'MMMM d, y').format(d);
}

/// Parses an API timestamp to local time, or null when there isn't one.
DateTime? tgParseDay(String? iso) {
  if (iso == null || iso.isEmpty) return null;
  return DateTime.tryParse(iso)?.toLocal();
}

/// The centred pill that separates one day from the next.
///
/// Translucent black rather than a theme colour: it sits directly on the
/// wallpaper, which can be anything from a pale fill to a dark photo, and a
/// dark scrim with white text is the one combination that stays legible on
/// both without knowing what is behind it.
class TgDateChip extends StatelessWidget {
  final String label;

  /// Floating chips sit over messages, so they carry a little more scrim.
  final bool floating;
  const TgDateChip({super.key, required this.label, this.floating = false});

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 5),
        decoration: BoxDecoration(
          color: Colors.black.withValues(alpha: floating ? 0.34 : 0.22),
          borderRadius: BorderRadius.circular(14),
        ),
        child: Text(
          label,
          style: tgText(13, color: Colors.white, weight: FontWeight.w600, letterSpacing: 0),
        ),
      ),
    );
  }
}

/// Tracks which day is at the top of a scrolling list, so a chip can report it
/// while the reader moves and get out of the way when they stop.
///
/// Item offsets are read from the widgets themselves rather than computed from
/// the scroll offset: bubbles have no fixed extent — a photo album and a
/// one-word reply differ by hundreds of pixels — so there is nothing to
/// multiply. Only mounted items answer, which is exactly the set on screen.
class TgDayTracker {
  final Map<String, GlobalKey> _keys = {};

  /// A stable key for [id], created on first use.
  GlobalKey keyFor(String id) => _keys.putIfAbsent(id, GlobalKey.new);

  void clear() => _keys.clear();

  /// The id of the topmost item still visible below [topEdge], or null when
  /// nothing is mounted yet.
  String? topmostVisible(List<String> idsInOrder, double topEdge) {
    for (final id in idsInOrder) {
      final box = _box(id);
      if (box == null) continue;
      if (box.localToGlobal(Offset.zero).dy + box.size.height > topEdge) return id;
    }
    return null;
  }

  /// Is any part of [id] still drawn below [topEdge]?
  ///
  /// Used to suppress the floating label while the day's own separator is in
  /// view. "Any part", not "all of it": the floating chip sits a few pixels
  /// under the top edge, so a separator that is merely half scrolled off still
  /// lands directly on top of it, and two identical chips overlapping is worse
  /// than either alone. The floating one takes over only once the separator
  /// has left entirely.
  bool isOnScreen(String id, double topEdge) {
    final box = _box(id);
    return box != null && box.localToGlobal(Offset.zero).dy + box.size.height > topEdge;
  }

  RenderBox? _box(String id) {
    final ctx = _keys[id]?.currentContext;
    if (ctx == null) return null;
    final box = ctx.findRenderObject();
    return box is RenderBox && box.attached ? box : null;
  }
}
