import 'package:flutter_test/flutter_test.dart';
import 'package:bytebox_app/features/chat/tg_dates.dart';

void main() {
  group('tgSameDay', () {
    test('a minute either side of midnight is two different days', () {
      final before = DateTime(2026, 8, 12, 23, 59);
      final after = DateTime(2026, 8, 13, 0, 1);
      expect(tgSameDay(before, after), isFalse);
      expect(tgSameDay(before, DateTime(2026, 8, 12, 0, 1)), isTrue);
    });

    test('same day-of-month in different months or years is not the same day', () {
      expect(tgSameDay(DateTime(2026, 8, 13), DateTime(2026, 9, 13)), isFalse);
      expect(tgSameDay(DateTime(2025, 8, 13), DateTime(2026, 8, 13)), isFalse);
    });
  });

  group('tgDayLabel', () {
    test('names today and yesterday rather than dating them', () {
      final now = DateTime.now();
      expect(tgDayLabel(now), 'Today');
      expect(tgDayLabel(now.subtract(const Duration(days: 1))), 'Yesterday');
    });

    test('drops the year within this year and keeps it beyond', () {
      final thisYear = DateTime(DateTime.now().year, 7, 21);
      // Skip if 21 July happens to be today/yesterday when this runs.
      if (tgDayLabel(thisYear) == 'Today' || tgDayLabel(thisYear) == 'Yesterday') return;
      expect(tgDayLabel(thisYear), 'July 21');
      expect(tgDayLabel(DateTime(DateTime.now().year - 3, 7, 21)), 'July 21, ${DateTime.now().year - 3}');
    });
  });

  group('tgParseDay', () {
    test('missing or unparseable timestamps yield null, not a fake date', () {
      // A bubble with no timestamp must not be given "today" by accident —
      // that would draw a day separator in the wrong place.
      expect(tgParseDay(null), isNull);
      expect(tgParseDay(''), isNull);
      expect(tgParseDay('not a date'), isNull);
      expect(tgParseDay('2026-08-13T10:00:00Z'), isNotNull);
    });
  });
}
