import 'package:flutter/services.dart';

/// Bridges to the native Android pinned-shortcut API so a channel can be added
/// to the home screen (deep-links back via `bytebox://channel/<id>`).
class ChannelShortcut {
  static const _channel = MethodChannel('bytebox/shortcuts');

  /// Requests a home-screen shortcut for [id] titled [title]. Returns true if
  /// the request was accepted (the OS then shows its own confirm on most
  /// launchers). Returns false if unsupported (e.g. iOS or an older launcher).
  static Future<bool> pin(String id, String title) async {
    try {
      final ok = await _channel.invokeMethod<bool>('pinChannel', {'id': id, 'title': title});
      return ok ?? false;
    } catch (_) {
      return false;
    }
  }
}
