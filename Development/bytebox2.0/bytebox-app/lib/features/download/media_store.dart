import 'package:flutter/services.dart';

/// Bridges to the native MediaStore helper (see MainActivity.kt). Publishes a
/// finished download from a local temp file into PUBLIC, file-manager-visible
/// storage: media go to the Gallery collections, everything else to
/// Download/ByteBox. Returns a human-readable location label (e.g.
/// "Download/ByteBox/report.pdf") or null if the platform save failed.
class MediaStoreSaver {
  static const _channel = MethodChannel('bytebox/media_store');

  /// [kind] is one of 'image' | 'video' | 'audio' | 'other'. Returns the openable
  /// [uri] (a `content://` URI on API 29+, an absolute file path on legacy) and a
  /// human-readable [label] (e.g. "Download/ByteBox/report.pdf"), or null on failure.
  static Future<({String uri, String label})?> saveToDownloads({
    required String srcPath,
    required String name,
    required String mime,
    required String kind,
  }) async {
    try {
      final res = await _channel.invokeMapMethod<String, String>('saveToDownloads', {
        'srcPath': srcPath,
        'name': name,
        'mime': mime,
        'kind': kind,
      });
      final uri = res?['uri'];
      final label = res?['label'];
      if (uri == null || label == null) return null;
      return (uri: uri, label: label);
    } on PlatformException {
      return null;
    } on MissingPluginException {
      return null;
    }
  }

  /// Opens a saved MediaStore download (content:// URI) with the right app via a
  /// native ACTION_VIEW (APK → package installer). Legacy file-path opens go
  /// through open_filex instead. Returns whether an app handled it.
  static Future<bool> openDownloaded(String uri, String mime) async {
    try {
      return await _channel.invokeMethod<bool>('openDownloaded', {'uri': uri, 'mime': mime}) ?? false;
    } on PlatformException {
      return false;
    } on MissingPluginException {
      return false;
    }
  }
}
