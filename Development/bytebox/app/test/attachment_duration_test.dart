import 'package:flutter_test/flutter_test.dart';
import 'package:bytebox_app/core/models.dart';

/// Locks the video duration badge (BUG_033). The value arrives as `duration_s`
/// on the attachment JSON — a float probed by ffprobe, absent on older servers
/// and on every non-video file. The badge must therefore be able to say
/// *nothing*: a missing duration rendered as "0:00" is a lie about the file,
/// and it would appear on every video uploaded before the field was plumbed
/// through.
Attachment att({dynamic duration}) => Attachment.fromJson({
      'id': 'f1',
      'name': 'clip.mp4',
      'size_bytes': 10,
      'kind': 'video',
      if (duration != null) 'duration_s': duration,
    });

void main() {
  group('durationLabel is null when there is nothing truthful to show', () {
    test('field absent (older server, or a non-video file)', () {
      expect(att().durationLabel, isNull);
    });
    test('zero — probed but unknown, NOT rendered as 0:00', () {
      expect(att(duration: 0).durationLabel, isNull);
    });
    test('negative is treated as unknown rather than formatted', () {
      expect(att(duration: -3).durationLabel, isNull);
    });
  });

  group('formats as m:ss, padding only the seconds', () {
    test('sub-minute keeps a leading 0: minute', () {
      expect(att(duration: 7).durationLabel, '0:07');
    });
    test('whole minute', () {
      expect(att(duration: 60).durationLabel, '1:00');
    });
    test('typical clip', () {
      expect(att(duration: 95).durationLabel, '1:35');
    });
    test('fractional seconds round rather than truncate', () {
      expect(att(duration: 59.6).durationLabel, '1:00');
    });
    test('an int in the JSON is accepted, not just a double', () {
      expect(att(duration: 42).durationLabel, '0:42');
    });
  });

  group('rolls over to h:mm:ss past an hour', () {
    test('exactly one hour', () {
      expect(att(duration: 3600).durationLabel, '1:00:00');
    });
    test('pads the minutes only in the hour form', () {
      expect(att(duration: 3725).durationLabel, '1:02:05');
    });
    test('multi-hour', () {
      expect(att(duration: 7384).durationLabel, '2:03:04');
    });
  });
}
