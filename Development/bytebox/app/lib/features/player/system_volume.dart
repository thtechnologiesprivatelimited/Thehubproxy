import 'package:flutter/services.dart';

/// The device's MEDIA volume (0–1).
///
/// The player's swipe gesture used to call `VideoPlayerController.setVolume`,
/// which is a per-player attenuation *on top of* the system volume — so the
/// in-app level and the phone's volume were two different things, and the
/// hardware buttons appeared to do nothing to the video. Driving the real
/// STREAM_MUSIC volume instead keeps the gesture, the on-screen HUD and the
/// hardware keys all showing the same number.
class SystemVolume {
  static const _ch = MethodChannel('bytebox/volume');

  /// Current media volume as 0–1 (falls back to 1.0 off-Android).
  static Future<double> get() async {
    try {
      final v = await _ch.invokeMethod<double>('get');
      return (v ?? 1.0).clamp(0.0, 1.0);
    } catch (_) {
      return 1.0;
    }
  }

  static Future<void> set(double value) async {
    try {
      await _ch.invokeMethod('set', {'value': value.clamp(0.0, 1.0)});
    } catch (_) {/* unsupported platform — gesture just won't move system volume */}
  }
}
