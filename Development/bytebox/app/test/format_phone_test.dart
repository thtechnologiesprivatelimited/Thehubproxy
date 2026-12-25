import 'package:flutter_test/flutter_test.dart';
import 'package:bytebox_app/features/account/account_screen.dart';

void main() {
  group('formatPhone', () {
    test('separates the dialling code from a ten-digit local number', () {
      expect(formatPhone('+919691260500'), '+91 9691260500');
      expect(formatPhone('+15551234567'), '+1 5551234567');
      expect(formatPhone('+441234567890'), '+44 1234567890');
    });

    test('leaves anything it cannot split confidently untouched', () {
      // A number spaced in the wrong place is worse than one not spaced at all,
      // so everything that is not "+ then more than ten digits" passes through.
      expect(formatPhone('9691260500'), '9691260500');
      expect(formatPhone('+919691'), '+919691');
      expect(formatPhone('+91 9691260500'), '+91 9691260500');
      expect(formatPhone('+91-969-126-0500'), '+91-969-126-0500');
      expect(formatPhone(''), '');
    });

    test('never drops or reorders a digit', () {
      for (final n in ['+919691260500', '+15551234567', '+8613800138000']) {
        final digits = (s) => s.replaceAll(RegExp(r'\D'), '');
        expect(digits(formatPhone(n)), digits(n), reason: '$n lost or moved a digit');
      }
    });
  });
}
