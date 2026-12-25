import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// Per-file resume positions. Stored locally so reopening a video/track picks up
/// where it was left. Kept tiny: cleared near the start or once effectively
/// finished so the bin doesn't grow and "play from beginning" still works.
String _key(String id) => 'pos.$id';

Future<void> saveResumePosition(FlutterSecureStorage ss, String fileId, Duration pos, Duration dur) async {
  if (dur == Duration.zero || pos < const Duration(seconds: 5) || (dur - pos) < const Duration(seconds: 8)) {
    await ss.delete(key: _key(fileId));
    return;
  }
  await ss.write(key: _key(fileId), value: pos.inMilliseconds.toString());
}

Future<Duration> readResumePosition(FlutterSecureStorage ss, String fileId) async {
  final raw = await ss.read(key: _key(fileId));
  final ms = int.tryParse(raw ?? '');
  return ms == null ? Duration.zero : Duration(milliseconds: ms);
}

/// Cycles through the standard playback speeds.
const playbackSpeeds = [1.0, 1.25, 1.5, 2.0, 0.75];

double nextSpeed(double current) {
  final i = playbackSpeeds.indexOf(current);
  return playbackSpeeds[(i + 1) % playbackSpeeds.length];
}
