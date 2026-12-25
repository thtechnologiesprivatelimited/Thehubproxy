import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';

/// Streaming SHA-256 (hex) of a batch of files, run on a background isolate via
/// [compute] so the CPU cost never janks the UI. Batching amortises the isolate
/// spawn across many files, keeping a large backup smooth. The result is aligned
/// to [paths]; an unreadable file comes back as null (the caller treats it as a
/// transient failure and retries next run).
Future<List<String?>> hashFilesInBackground(List<String> paths) {
  if (paths.isEmpty) return Future.value(const <String?>[]);
  return compute(_hashBatch, paths);
}

Future<List<String?>> _hashBatch(List<String> paths) async {
  final out = <String?>[];
  for (final p in paths) {
    try {
      // Streaming so a large video never loads fully into memory.
      final digest = await sha256.bind(File(p).openRead()).first;
      out.add(digest.toString());
    } catch (_) {
      out.add(null);
    }
  }
  return out;
}
