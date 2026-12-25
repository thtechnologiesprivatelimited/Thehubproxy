import 'package:flutter/services.dart';

/// Drives the native Android foreground upload service (see UploadService.kt).
/// It keeps chat/channel uploads alive while the app is backgrounded and shows a
/// live progress notification. Ref-counted so concurrent uploads share one
/// notification and it only stops once the last upload finishes. No-ops on
/// platforms without the service (iOS / failures are swallowed).
class UploadNotifier {
  static const _ch = MethodChannel('bytebox/upload_service');
  static int _active = 0;

  /// Registers one more active upload; starts the service on the first.
  static Future<void> begin(String title) async {
    _active++;
    try {
      if (_active == 1) {
        await _ch.invokeMethod('start', {'title': title, 'indeterminate': true});
      } else {
        await _ch.invokeMethod('update', {'title': title, 'indeterminate': true});
      }
    } catch (_) {/* service unavailable — uploads still run in-app */}
  }

  /// Updates the notification title + progress (0–100; -1/indeterminate).
  static Future<void> progress(String title, {int percent = -1}) async {
    if (_active <= 0) return;
    try {
      await _ch.invokeMethod('update', {
        'title': title,
        'progress': percent,
        'indeterminate': percent < 0,
      });
    } catch (_) {}
  }

  /// Marks one upload done; stops the service when none remain.
  static Future<void> end() async {
    _active--;
    if (_active <= 0) {
      _active = 0;
      try {
        await _ch.invokeMethod('stop');
      } catch (_) {}
    }
  }
}
