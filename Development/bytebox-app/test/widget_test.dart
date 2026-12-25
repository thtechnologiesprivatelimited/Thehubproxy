import 'package:flutter_test/flutter_test.dart';

import 'package:bytebox_app/core/models.dart';

void main() {
  test('formatBytes renders human sizes', () {
    expect(formatBytes(0), '0 B');
    expect(formatBytes(1024), '1.0 KB');
    expect(formatBytes(1099511627776), '1.0 TB');
    expect(formatBytes(512), '512 B');
    expect(formatBytes(-1), 'Unlimited');
  });
}
