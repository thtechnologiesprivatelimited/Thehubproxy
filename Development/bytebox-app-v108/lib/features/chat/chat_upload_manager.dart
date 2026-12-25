// App-scoped engine for chat/channel attachment uploads. Owns each in-flight
// upload (and its optimistic album card state) so a transfer keeps running —
// and stays visible — when you leave the thread, switch chats, or background the
// app. The chat/channel screens render pending cards from here and listen to
// [delivered] to append the posted message/post once the upload lands.
//
// Uploads are also PERSISTED (a small JSON snapshot of the queue), so if the OS
// kills the app mid-upload they're restored and resumed the next time the app
// opens — as long as the source files still exist (content-addressed dedup keeps
// re-uploads cheap). This replaces the old per-screen `_pending` list, whose
// uploads cancelled the moment you navigated away.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../../core/api_client.dart';
import 'pending_upload.dart';

/// One managed chat/channel upload: the optimistic [PendingUpload] (files +
/// per-file progress + cancel token) plus the serializable details needed to
/// send the message/post and to restore it after an app restart.
class ChatUploadJob {
  final String id;
  final String targetId; // conversationId or channelId
  final bool isChannel;
  final String caption;
  final String? replyToId;
  final bool asFile; // video sent "as a file" → carries meta {as_file:true}
  final List<String> filePaths; // source files, for persistence/restore
  final PendingUpload pending; // runtime state (progress, cancel token)

  ChatUploadJob({
    required this.id,
    required this.targetId,
    required this.isChannel,
    required this.caption,
    required this.replyToId,
    required this.asFile,
    required this.filePaths,
    required this.pending,
  });

  Map<String, dynamic> toJson() => {
        'targetId': targetId,
        'isChannel': isChannel,
        'caption': caption,
        'replyToId': replyToId,
        'asFile': asFile,
        // Persist only the attachments still in play, so a job restored after an
        // app kill doesn't resurrect ones the user individually cancelled.
        'filePaths': [
          for (var i = 0; i < filePaths.length; i++)
            if (i >= pending.cancelled.length || !pending.cancelled[i]) filePaths[i],
        ],
      };

  /// Rebuilds a job from its snapshot with a fresh [PendingUpload] (progress
  /// starts over — the transfer re-runs from the beginning on resume). The [id]
  /// is assigned fresh by the manager so it can't collide with a live job.
  static ChatUploadJob? fromJson(Map<String, dynamic> j, String id) {
    final paths = ((j['filePaths'] as List?) ?? const []).cast<String>();
    if (paths.isEmpty) return null;
    final files = paths.map(File.new).toList();
    final caption = (j['caption'] as String?) ?? '';
    return ChatUploadJob(
      id: id,
      targetId: j['targetId'] as String,
      isChannel: (j['isChannel'] as bool?) ?? false,
      caption: caption,
      replyToId: j['replyToId'] as String?,
      asFile: (j['asFile'] as bool?) ?? false,
      filePaths: paths,
      pending: PendingUpload(files, caption),
    );
  }

  /// Whether every source file still exists — a restored job whose files were
  /// deleted while the app was gone can't be resumed and is dropped.
  bool get filesExist => filePaths.every((p) => File(p).existsSync());
}

/// A posted message/post delivered by a finished upload, tagged with its thread
/// so the open screen can append it (dedup by id keeps reload-on-reentry safe).
typedef Delivered = ({String targetId, dynamic posted});

class ChatUploadManager extends Notifier<List<ChatUploadJob>> {
  final _delivered = StreamController<Delivered>.broadcast();
  int _seq = 0;

  static const _kQueue = 'chat.upload.queue';

  FlutterSecureStorage get _store => ref.read(secureStorageProvider);

  /// Fires when an upload finishes and its message/post is created.
  Stream<Delivered> get delivered => _delivered.stream;

  @override
  List<ChatUploadJob> build() {
    ref.onDispose(_delivered.close);
    _restore();
    return const [];
  }

  /// Pending uploads for one thread (its optimistic cards).
  List<ChatUploadJob> forTarget(String targetId) =>
      state.where((j) => j.targetId == targetId).toList();

  /// Enqueue an upload and start it immediately. The job (and its card) lives
  /// here, independent of any screen, until it completes or is cancelled — and
  /// is persisted so it survives an app kill.
  ChatUploadJob enqueue({
    required String targetId,
    required bool isChannel,
    required List<File> files,
    String caption = '',
    String? replyToId,
    bool asFile = false,
  }) {
    final job = ChatUploadJob(
      id: 'up-${_seq++}',
      targetId: targetId,
      isChannel: isChannel,
      caption: caption,
      replyToId: replyToId,
      asFile: asFile,
      filePaths: files.map((f) => f.path).toList(),
      pending: PendingUpload(files, caption),
    );
    state = [...state, job];
    _persist();
    _run(job);
    return job;
  }

  Future<void> _run(ChatUploadJob job) async {
    final api = ref.read(apiClientProvider);
    final meta = job.asFile ? {'as_file': true} : null;
    final ok = await runPendingUpload(job.pending, api, (ids, caption) async {
      final posted = job.isChannel
          ? await api.createChannelPost(job.targetId, fileIds: ids, body: caption, meta: meta)
          : await api.sendMessage(job.targetId, fileIds: ids, body: caption, replyToId: job.replyToId, meta: meta);
      // Drop from the persisted queue the instant the message lands, so a kill
      // right after can't re-post it on the next launch.
      _remove(job.id);
      if (!_delivered.isClosed) _delivered.add((targetId: job.targetId, posted: posted));
    });
    // Success already removed it above. Cancel removed it in cancel(). A failure
    // keeps the job (card shows Retry) and is re-persisted so a later restart can
    // resume it.
    if (!ok && job.pending.failed) _persist();
  }

  void cancel(String id) {
    for (final j in state) {
      if (j.id == id) {
        j.pending.cancel();
        break;
      }
    }
    _remove(id);
  }

  /// Cancels ONE attachment of a job. The rest of the batch keeps uploading and
  /// still gets sent — only when every attachment has been cancelled does the
  /// whole job (and its card) go away.
  void cancelFile(String id, int index) {
    for (final j in state) {
      if (j.id == id) {
        j.pending.cancelFile(index);
        if (j.pending.allCancelled) {
          _remove(id);
        } else {
          _persist(); // snapshot now excludes the dropped attachment
        }
        break;
      }
    }
  }

  void retry(String id) {
    for (final j in state) {
      if (j.id == id) {
        j.pending.reset();
        _run(j);
        break;
      }
    }
  }

  void _remove(String id) {
    if (state.any((j) => j.id == id)) {
      state = state.where((j) => j.id != id).toList();
      _persist();
    }
  }

  Future<void> _persist() async {
    try {
      await _store.write(key: _kQueue, value: jsonEncode(state.map((j) => j.toJson()).toList()));
    } catch (_) {/* best effort — persistence is a resilience nicety */}
  }

  /// Restores any uploads that were in-flight when the app was last killed and
  /// resumes them (dropping ones whose source files are gone). Runs once, on the
  /// manager's first build.
  Future<void> _restore() async {
    String? raw;
    try {
      raw = await _store.read(key: _kQueue);
    } catch (_) {
      return;
    }
    if (raw == null || raw.isEmpty) return;
    List<ChatUploadJob> restored;
    try {
      // Fresh ids (up-${_seq++}) so a restored job can't collide with one
      // enqueued while restore was still running.
      restored = (jsonDecode(raw) as List)
          .map((e) => ChatUploadJob.fromJson((e as Map).cast<String, dynamic>(), 'up-${_seq++}'))
          .whereType<ChatUploadJob>()
          .where((j) => j.filesExist)
          .toList();
    } catch (_) {
      await _store.delete(key: _kQueue); // corrupt snapshot — start clean
      return;
    }
    if (restored.isEmpty) {
      await _store.delete(key: _kQueue);
      return;
    }
    state = [...restored, ...state];
    await _persist();
    for (final j in restored) {
      _run(j); // resume from the start (dedup makes already-sent bytes cheap)
    }
  }

  /// Fire-and-forget share of an already-uploaded file (or text) to many
  /// destinations at once. Runs in the background — the caller closes the share
  /// sheet immediately and stays where they are (Telegram-style). Any open
  /// target screen appends the sent item via [delivered]. Returns how many
  /// destinations succeeded (callers may ignore it).
  Future<int> shareTo(
    List<({String id, bool isChannel})> dests, {
    String body = '',
    List<String>? fileIds,
  }) async {
    final api = ref.read(apiClientProvider);
    var sent = 0;
    await Future.wait(dests.map((d) async {
      try {
        final posted = d.isChannel
            ? await api.createChannelPost(d.id, body: body, fileIds: fileIds)
            : await api.sendMessage(d.id, body: body, fileIds: fileIds);
        sent++;
        if (!_delivered.isClosed) _delivered.add((targetId: d.id, posted: posted));
      } catch (_) {/* best effort per destination */}
    }));
    return sent;
  }
}

final chatUploadManagerProvider =
    NotifierProvider<ChatUploadManager, List<ChatUploadJob>>(ChatUploadManager.new);
