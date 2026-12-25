import 'package:flutter/material.dart';

import '../../core/models.dart';
import '../../theme/tokens.dart';

/// A single stat bar in an assistant reply (category breakdown, etc.).
class StatBar {
  final String label;
  final String value;
  final double fraction; // 0..1 of the largest
  final Color color;
  const StatBar(this.label, this.value, this.fraction, this.color);
}

/// A structured Byte AI answer: a line of text, an optional icon, optional file
/// results to render, optional stat bars, and an optional suggested action.
class ByteAiReply {
  final String text;
  final IconData icon;
  final List<FileItem> files;
  final List<StatBar> stats;
  final String? actionLabel;
  final String? actionRoute; // 'files' | 'backup' | 'premium' | null
  const ByteAiReply(this.text, {this.icon = Icons.auto_awesome_rounded, this.files = const [], this.stats = const [], this.actionLabel, this.actionRoute});
}

/// On-device assistant. No API key, no network: it answers questions by reasoning
/// over the user's real files and storage. Genuinely useful for the basics —
/// finding files, breaking down storage, freeing space, counting, searching.
class ByteAiEngine {
  final List<FileItem> files;
  final User? user;
  ByteAiEngine({required this.files, this.user});

  static const _catColors = {
    FileKind.image: Color(0xFF2563EB),
    FileKind.video: Color(0xFF7C3AED),
    FileKind.doc: Color(0xFFEA580C),
    FileKind.audio: Color(0xFF059669),
    FileKind.archive: Color(0xFF475569),
    FileKind.other: Color(0xFF64748B),
  };

  int _size(Iterable<FileItem> fs) => fs.fold<int>(0, (a, b) => a + b.sizeBytes);
  List<FileItem> _ofKind(FileKind k) => files.where((f) => f.kind == k).toList();

  ByteAiReply respond(String raw) {
    final q = raw.toLowerCase().trim();
    if (q.isEmpty) return greeting();
    bool has(List<String> ks) => ks.any((k) => q.contains(k));

    if (has(['hello', 'hey', 'hi ', 'what can you', 'who are you', 'help me', 'how do you', 'what do you do']) || q == 'hi') {
      return greeting();
    }
    if (has(["what's using", 'what is using', 'using my space', 'space breakdown', 'storage breakdown', 'taking up', 'what is taking', 'biggest categor', 'where is my space'])) {
      return breakdown();
    }
    if (has(['duplicate', 'duplicates', 'same file', 'copies', 'redundant', 'identical'])) {
      return duplicates();
    }
    if (has(['free up', 'free space', 'clean up', 'cleanup', 'largest', 'biggest file', 'large file', 'make space', 'reduce', 'save space'])) {
      return largeFiles();
    }
    if (has(['how much space', 'space left', 'storage left', 'remaining', 'quota', 'how full', 'space do i have', 'total storage', 'my storage'])) {
      return storage();
    }
    if (has(['summarize', 'summary', 'read my', 'read the', 'what does it say'])) {
      return summarize();
    }
    if (has(['organize', 'organise', 'sort my', 'group my', 'tidy'])) {
      return organize();
    }
    if (has(['how many'])) {
      return counts(q);
    }
    if (has(['recent', 'latest', 'newest', 'last upload', 'new files', 'just added'])) {
      return recent();
    }
    if (has(['video', 'movie', 'clip', 'mp4', 'reel'])) return byKind(FileKind.video, 'videos');
    if (has(['photo', 'image', 'picture', 'pics', 'jpg', 'png', 'gallery', 'selfie'])) return byKind(FileKind.image, 'photos');
    if (has(['document', 'docs', 'pdf', 'word', 'spreadsheet', 'sheet'])) return byKind(FileKind.doc, 'documents');
    if (has(['audio', 'music', 'song', 'mp3', 'track', 'podcast'])) return byKind(FileKind.audio, 'audio files');

    final term = _extractTerm(q);
    if (term != null && term.length >= 2) return search(term);
    return fallback();
  }

  ByteAiReply greeting() {
    final n = files.length;
    return ByteAiReply(
      "Hi! I'm Byte AI, your cloud assistant. I can see your $n ${n == 1 ? 'file' : 'files'} and ${_human(_size(files))} of backups. Ask me to find files, break down your storage, or free up space.",
      icon: Icons.waving_hand_rounded,
    );
  }

  ByteAiReply byKind(FileKind k, String label) {
    final fs = _ofKind(k)..sort((a, b) => b.sizeBytes.compareTo(a.sizeBytes));
    if (fs.isEmpty) {
      return ByteAiReply("You don't have any $label backed up yet. Tap the + button to upload some, or turn on auto-backup.", icon: Icons.search_off_rounded, actionLabel: 'Open Backup', actionRoute: 'backup');
    }
    return ByteAiReply(
      "Found ${fs.length} $label totalling ${_human(_size(fs))}. Here ${fs.length == 1 ? 'it is' : 'are the largest'}:",
      icon: _iconFor(k),
      files: fs.take(5).toList(),
    );
  }

  ByteAiReply breakdown() {
    if (files.isEmpty) return _empty();
    final entries = <FileKind, int>{};
    for (final k in FileKind.values) {
      final s = _size(_ofKind(k));
      if (s > 0) entries[k] = s;
    }
    final sorted = entries.entries.toList()..sort((a, b) => b.value.compareTo(a.value));
    final maxV = sorted.first.value;
    final total = _size(files);
    final bars = sorted.map((e) => StatBar(_labelFor(e.key), _human(e.value), e.value / maxV, _catColors[e.key] ?? AppColors.primary)).toList();
    final top = _labelFor(sorted.first.key);
    return ByteAiReply(
      "Your ${_human(total)} of backups break down like this. $top take the most room.",
      icon: Icons.donut_large_rounded,
      stats: bars,
    );
  }

  ByteAiReply largeFiles() {
    if (files.isEmpty) return _empty();
    final big = [...files]..sort((a, b) => b.sizeBytes.compareTo(a.sizeBytes));
    final top = big.take(5).toList();
    final reclaim = _size(top);
    return ByteAiReply(
      "Your biggest files are below — clearing these ${top.length} would free about ${_human(reclaim)}. Tap any to review or delete it.",
      icon: Icons.cleaning_services_rounded,
      files: top,
    );
  }

  /// Duplicate detection, fully on-device: files that share a content hash
  /// (blob_sha256) are byte-identical. The redundant copies still count against
  /// quota under the dedup model, so removing them genuinely frees space.
  ByteAiReply duplicates() {
    if (files.isEmpty) return _empty();
    final byHash = <String, List<FileItem>>{};
    for (final f in files) {
      final h = f.blobSha256;
      if (h == null || h.isEmpty) continue;
      byHash.putIfAbsent(h, () => []).add(f);
    }
    final groups = byHash.values.where((g) => g.length > 1).toList();
    if (groups.isEmpty) {
      return const ByteAiReply(
        "Good news — I didn't find any duplicate files. Nothing to clean up here.",
        icon: Icons.verified_rounded,
      );
    }
    var reclaim = 0;
    final extras = <FileItem>[];
    for (final g in groups) {
      reclaim += g.first.sizeBytes * (g.length - 1);
      extras.addAll(g.skip(1)); // keep one, the rest are redundant
    }
    final n = extras.length;
    return ByteAiReply(
      "I found ${groups.length} ${groups.length == 1 ? 'set' : 'sets'} of duplicates — $n redundant ${n == 1 ? 'copy' : 'copies'} taking about ${_human(reclaim)}. Deleting the extras reclaims that space:",
      icon: Icons.copy_all_rounded,
      files: extras.take(6).toList(),
    );
  }

  ByteAiReply storage() {
    final u = user;
    if (u == null) return _empty();
    final used = u.usedBytes;
    final total = u.quotaBytes;
    final free = (total - used).clamp(0, total);
    final pct = total == 0 ? 0 : (used / total * 100);
    return ByteAiReply(
      u.unlimited
          ? "You're on an unlimited plan. You've backed up ${_human(used)} so far across ${files.length} files."
          : "You've used ${_human(used)} of ${_human(total)} (${pct.toStringAsFixed(pct < 1 ? 1 : 0)}%). That leaves ${_human(free)} free — plenty of room.",
      icon: Icons.cloud_rounded,
      stats: u.unlimited ? const [] : [StatBar('Used', _human(used), total == 0 ? 0 : used / total, AppColors.primary)],
    );
  }

  ByteAiReply counts(String q) {
    FileKind? k;
    if (q.contains('video')) k = FileKind.video;
    if (q.contains('photo') || q.contains('image') || q.contains('pic')) k = FileKind.image;
    if (q.contains('doc') || q.contains('pdf')) k = FileKind.doc;
    if (q.contains('audio') || q.contains('music') || q.contains('song')) k = FileKind.audio;
    if (k != null) {
      final fs = _ofKind(k);
      return ByteAiReply("You have ${fs.length} ${_labelFor(k).toLowerCase()} (${_human(_size(fs))}).", icon: _iconFor(k));
    }
    return ByteAiReply("You have ${files.length} files backed up, using ${_human(_size(files))} in total.", icon: Icons.tag_rounded);
  }

  ByteAiReply recent() {
    if (files.isEmpty) return _empty();
    final r = [...files];
    r.sort((a, b) => (b.createdAt ?? '').compareTo(a.createdAt ?? ''));
    return ByteAiReply("Here are your most recent backups:", icon: Icons.history_rounded, files: r.take(5).toList());
  }

  ByteAiReply summarize() {
    final docs = _ofKind(FileKind.doc);
    final base = "Reading inside documents is coming soon — I can't open file contents just yet.";
    if (docs.isEmpty) return ByteAiReply("$base You don't have any documents backed up right now.", icon: Icons.description_rounded);
    return ByteAiReply("$base Meanwhile, here are the documents you've backed up:", icon: Icons.description_rounded, files: docs.take(5).toList());
  }

  ByteAiReply organize() {
    if (files.isEmpty) return _empty();
    final parts = <String>[];
    for (final k in FileKind.values) {
      final c = _ofKind(k).length;
      if (c > 0) parts.add('$c ${_labelFor(k).toLowerCase()}');
    }
    return ByteAiReply(
      "Here's how your files group: ${parts.join(', ')}. Open the Files tab and use the category chips to keep each type together.",
      icon: Icons.auto_awesome_motion_rounded,
      actionLabel: 'Open Files',
      actionRoute: 'files',
    );
  }

  ByteAiReply search(String term) {
    final hits = files.where((f) => f.name.toLowerCase().contains(term)).toList()..sort((a, b) => b.sizeBytes.compareTo(a.sizeBytes));
    if (hits.isEmpty) {
      return ByteAiReply("I couldn't find anything matching \"$term\". Try a different word, or browse the Files tab.", icon: Icons.search_off_rounded, actionLabel: 'Open Files', actionRoute: 'files');
    }
    return ByteAiReply("Found ${hits.length} ${hits.length == 1 ? 'match' : 'matches'} for \"$term\":", icon: Icons.search_rounded, files: hits.take(6).toList());
  }

  ByteAiReply fallback() => const ByteAiReply(
        "I can help you with your cloud. Try: \"find my videos\", \"what's using my space?\", \"free up space\", or \"how many photos do I have?\"",
        icon: Icons.lightbulb_outline_rounded,
      );

  ByteAiReply _empty() => const ByteAiReply(
        "There's nothing backed up yet, so there's nothing for me to look through. Tap + to upload, or turn on auto-backup.",
        icon: Icons.cloud_off_rounded,
        actionLabel: 'Open Backup',
        actionRoute: 'backup',
      );

  // ── helpers ──
  String? _extractTerm(String q) {
    for (final lead in ['find ', 'search ', 'show me ', 'where is ', 'look for ', 'do i have ']) {
      final i = q.indexOf(lead);
      if (i >= 0) {
        var t = q.substring(i + lead.length).trim();
        t = t.replaceAll(RegExp(r'^(my|the|a|any|all)\s+'), '').replaceAll(RegExp(r'[?.!]'), '').trim();
        if (t.isNotEmpty) return t;
      }
    }
    return null;
  }

  String _human(int b) => formatBytes(b);

  String _labelFor(FileKind k) => switch (k) {
        FileKind.image => 'Photos',
        FileKind.video => 'Videos',
        FileKind.doc => 'Documents',
        FileKind.audio => 'Audio',
        FileKind.archive => 'Archives',
        FileKind.app => 'Apps',
        FileKind.other => 'Other files',
      };

  IconData _iconFor(FileKind k) => switch (k) {
        FileKind.image => Icons.image_rounded,
        FileKind.video => Icons.play_circle_fill_rounded,
        FileKind.doc => Icons.description_rounded,
        FileKind.audio => Icons.music_note_rounded,
        FileKind.archive => Icons.folder_zip_rounded,
        FileKind.app => Icons.android_rounded,
        FileKind.other => Icons.insert_drive_file_rounded,
      };
}
