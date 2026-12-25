import 'dart:async';

/// Runs [worker] over [items] with at most [concurrency] tasks in flight at
/// once, preserving result order.
///
/// Unlike a bare `Future.wait(items.map(worker))` — which fires *everything* at
/// once and can saturate the network, open hundreds of sockets, or OOM on big
/// payloads — this keeps a fixed number of workers pulling from a shared cursor.
/// Dart's single-threaded event loop makes the `_next++` cursor race-free: a
/// worker claims its index synchronously before it awaits, so no two workers get
/// the same item.
///
/// A worker that throws leaves that slot `null` (its error is swallowed) — the
/// pool never aborts the whole batch for one failure. Callers that need per-item
/// error handling should catch inside [worker] and return a sentinel.
///
/// If [stopEarly] returns true, no further items are started; in-flight tasks
/// still run to completion.
Future<List<R?>> runPooled<T, R>(
  List<T> items,
  Future<R> Function(T item, int index) worker, {
  int concurrency = 3,
  bool Function()? stopEarly,
}) async {
  final results = List<R?>.filled(items.length, null);
  if (items.isEmpty) return results;

  var cursor = 0;
  Future<void> runWorker() async {
    while (true) {
      if (stopEarly != null && stopEarly()) return;
      final i = cursor++; // claimed synchronously — safe on the single-threaded loop
      if (i >= items.length) return;
      try {
        results[i] = await worker(items[i], i);
      } catch (_) {
        // Leave null; the worker owns its own error reporting if it cares.
      }
    }
  }

  final n = concurrency < 1
      ? 1
      : (concurrency > items.length ? items.length : concurrency);
  await Future.wait([for (var k = 0; k < n; k++) runWorker()]);
  return results;
}
