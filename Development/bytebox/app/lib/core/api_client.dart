import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import 'env.dart';
import 'models.dart';

final secureStorageProvider = Provider<FlutterSecureStorage>(
  (ref) => const FlutterSecureStorage(),
);

final apiClientProvider = Provider<ApiClient>((ref) {
  return ApiClient(ref.read(secureStorageProvider));
});

const _kAccess = 'bytebox.access';
const _kRefresh = 'bytebox.refresh';

/// Best-effort human-readable message from an API failure. Prefers the server's
/// `{"error":{"message"}}` body, special-cases storage-full (413) and offline,
/// and falls back to [fallback]. Shared so error surfaces stay consistent.
String apiErrorMessage(Object e, {String fallback = 'Something went wrong.'}) {
  if (e is DioException) {
    // Quota: the API returns 413 with code "quota_exceeded" on upload/probe.
    final data = e.response?.data;
    final serverMsg = (data is Map && data['error'] is Map) ? data['error']['message'] as String? : null;
    final code = (data is Map && data['error'] is Map) ? data['error']['code'] as String? : null;
    if (e.response?.statusCode == 413 || code == 'quota_exceeded') {
      return 'Your ByteBox storage is full. Free up space to keep backing up.';
    }
    switch (e.type) {
      case DioExceptionType.connectionError:
      case DioExceptionType.connectionTimeout:
      case DioExceptionType.sendTimeout:
      case DioExceptionType.receiveTimeout:
        return 'No internet connection. Backup will resume when you\'re back online.';
      default:
        break;
    }
    if (serverMsg != null && serverMsg.isNotEmpty) return serverMsg;
    if (e.response == null) {
      return 'No internet connection. Backup will resume when you\'re back online.';
    }
  }
  return fallback;
}

/// Thin Dio wrapper: injects the bearer token, transparently refreshes on 401,
/// and exposes typed calls against bytebox-api.
class ApiClient {
  final FlutterSecureStorage _storage;
  late final Dio _dio;

  ApiClient(this._storage) {
    _dio = Dio(BaseOptions(
      baseUrl: Env.apiBaseUrl,
      connectTimeout: const Duration(seconds: 15),
      receiveTimeout: const Duration(seconds: 30),
      contentType: 'application/json',
    ));

    _dio.interceptors.add(InterceptorsWrapper(
      onRequest: (options, handler) async {
        final token = await accessToken();
        if (token != null) options.headers['Authorization'] = 'Bearer $token';
        handler.next(options);
      },
      onError: (e, handler) async {
        final isAuthCall = e.requestOptions.path.startsWith('/v1/auth');
        // FormData is a one-shot stream — it can't be replayed on retry, so a
        // refreshed upload would send an empty body. Surface the 401 instead.
        final replayable = e.requestOptions.data is! FormData;
        if (e.response?.statusCode == 401 &&
            !isAuthCall &&
            replayable &&
            e.requestOptions.extra['retried'] != true) {
          if (await _refresh()) {
            final req = e.requestOptions;
            req.extra['retried'] = true;
            // _refresh() → _saveTokens() has already refreshed the cache.
            final token = await accessToken();
            if (token != null) req.headers['Authorization'] = 'Bearer $token';
            try {
              final clone = await _dio.fetch(req);
              return handler.resolve(clone);
            } catch (retryErr) {
              // Nikhil's fix, kept: the refresh SUCCEEDED, so this session is
              // valid. Falling through reported the ORIGINAL 401, and the
              // bootstrap treats a 401 as a hard sign-out — one dropped
              // connection during the replay would delete the user's tokens and
              // dump them on the sign-in screen. Surface the replay's own
              // failure instead.
              if (retryErr is DioException) return handler.next(retryErr);
              return handler.next(DioException(
                requestOptions: req,
                type: DioExceptionType.unknown,
                error: retryErr,
              ));
            }
          }
        }
        handler.next(e);
      },
    ));
  }

  /// In-flight refresh, shared by every caller until it settles. See [_refresh].
  Future<bool>? _refreshing;

  // In-memory copy of the access token. Header-building (authHeaders → every
  // request and every media poster/thumbnail) used to hit secure storage on
  // each call; on Android those Keystore-backed reads are slow (~tens of ms) and
  // serialize on one platform channel, so a screen full of video posters stalled
  // waiting on N storage reads before any image request fired. This cache is
  // kept in lock-step with storage — seeded on save, nulled on clear — and every
  // token write funnels through _saveTokens/clearTokens, so it can't drift.
  String? _accessCache;
  bool _accessCacheLoaded = false;

  /// Single-flight token refresh. Refresh tokens are single-use (the server
  /// rotates them on every call), so concurrent 401s MUST NOT each refresh
  /// independently: the first would rotate the token and the rest would then
  /// POST the now-stale token, get `invalid_refresh`, and `clearTokens()` —
  /// wiping the session that was just refreshed. This happens routinely because
  /// the access token lives 24h while several screens load in parallel on open.
  /// Funnelling everyone through one shared future fixes the race.
  Future<bool> _refresh() => _refreshing ??= _doRefresh().whenComplete(() => _refreshing = null);

  Future<bool> _doRefresh() async {
    final rt = await _storage.read(key: _kRefresh);
    if (rt == null) return false;
    try {
      final res = await Dio(BaseOptions(baseUrl: Env.apiBaseUrl)).post(
        '/v1/auth/refresh',
        data: {'refresh_token': rt},
      );
      final data = res.data;
      final access = data is Map ? data['access_token'] : null;
      final refresh = data is Map ? data['refresh_token'] : null;
      // Malformed-but-recoverable response: don't nuke the session, just fail.
      if (access is! String || refresh is! String) return false;
      await _saveTokens(access, refresh);
      return true;
    } on DioException catch (e) {
      // Only clear on an actual auth rejection; transient/network errors keep the session.
      if (e.response?.statusCode == 401) await clearTokens();
      return false;
    } catch (_) {
      return false;
    }
  }

  Future<void> _saveTokens(String access, String refresh) async {
    _accessCache = access;
    _accessCacheLoaded = true;
    await _storage.write(key: _kAccess, value: access);
    await _storage.write(key: _kRefresh, value: refresh);
  }

  Future<void> clearTokens() async {
    _accessCache = null;
    _accessCacheLoaded = true;
    await _storage.delete(key: _kAccess);
    await _storage.delete(key: _kRefresh);
  }

  Future<bool> hasToken() async => (await accessToken()) != null;

  Future<AuthResult> _auth(String path, Map<String, dynamic> body) async {
    final res = await _dio.post(path, data: body);
    final result = AuthResult.fromJson(res.data as Map<String, dynamic>);
    await _saveTokens(result.accessToken, result.refreshToken);
    return result;
  }

  Future<AuthResult> register(String email, String password, String name, {String? referralCode}) =>
      _auth('/v1/auth/register', {
        'email': email,
        'password': password,
        'display_name': name,
        if (referralCode != null && referralCode.trim().isNotEmpty) 'referral_code': referralCode.trim(),
      });

  Future<AuthResult> login(String email, String password) =>
      _auth('/v1/auth/login', {'email': email, 'password': password});

  Future<void> otpRequest(String phone) =>
      _dio.post('/v1/auth/otp/request', data: {'phone': phone});

  Future<AuthResult> otpVerify(String phone, String code) =>
      _auth('/v1/auth/otp/verify', {'phone': phone, 'code': code});

  /// Exchanges a verified MSG91 OTP-widget access token for a ByteBox session.
  Future<AuthResult> msg91Verify(String accessToken) =>
      _auth('/v1/auth/msg91/verify', {'access_token': accessToken});

  Future<User> me() async {
    final res = await _dio.get('/v1/me');
    return User.fromJson(res.data as Map<String, dynamic>);
  }

  /// Confirms the 6-digit email verification code; returns the updated user
  /// (email_verified = true). Throws on a wrong/expired code.
  Future<User> verifyEmail(String code) async {
    final res = await _dio.post('/v1/me/email/verify', data: {'code': code});
    return User.fromJson((res.data as Map).cast<String, dynamic>());
  }

  /// Re-sends the email verification code to the account's email.
  Future<void> resendEmailCode() => _dio.post('/v1/me/email/resend');

  /// Registers this device's FCM push token with the backend so the server can
  /// target it for notifications. [platform] is 'ios' or 'android'.
  Future<void> registerDevice(String token, String platform) =>
      _dio.post('/v1/devices', data: {'token': token, 'platform': platform});

  /// First-party analytics: post a small batch of client events to our own
  /// backend (no third-party SDK). Best-effort — callers swallow failures.
  Future<void> trackEvents(List<Map<String, dynamic>> events) =>
      _dio.post('/v1/events', data: {'events': events});

  Future<Listing> listFiles() async {
    final res = await _dio.get('/v1/files');
    return Listing.fromJson(res.data as Map<String, dynamic>);
  }

  Future<AuthResult> googleAuth(String idToken) => _auth('/v1/auth/google', {'id_token': idToken});

  Future<void> logout() async {
    final rt = await _storage.read(key: _kRefresh);
    await clearTokens();
    try {
      await _dio.post('/v1/auth/logout', data: {'refresh_token': rt});
    } catch (_) {/* best effort */}
  }

  /// Permanently deletes the signed-in account, then clears local tokens. The
  /// server recycles the user's files, revokes sessions, and frees the
  /// email/phone for re-registration. Irreversible — confirm in the UI first.
  Future<void> deleteAccount() async {
    await _dio.delete('/v1/me');
    await clearTokens();
  }

  // ── Account ──────────────────────────────────────────────────────────────
  /// The access token, served from an in-memory cache after the first read so
  /// repeated header-building (posters, thumbnails, every request) is instant.
  Future<String?> accessToken() async {
    if (_accessCacheLoaded) return _accessCache;
    _accessCache = await _storage.read(key: _kAccess);
    _accessCacheLoaded = true;
    return _accessCache;
  }
  String fileContentUrl(String id) => '${Env.apiBaseUrl}/v1/files/$id/content';
  // Transcoded, broadly-playable copy (falls back to the original server-side).
  String fileStreamUrl(String id) => '${Env.apiBaseUrl}/v1/files/$id/stream';

  /// Fetches the raw .srt/.vtt caption text for a video (empty if none).
  Future<String> fetchSubtitle(String id) async {
    final res = await _dio.get<String>('/v1/files/$id/subtitle',
        options: Options(responseType: ResponseType.plain));
    return res.data ?? '';
  }

  /// Uploads a .srt/.vtt caption track for a video.
  Future<void> uploadSubtitle(String id, String content) => _dio.put(
        '/v1/files/$id/subtitle',
        data: content,
        options: Options(contentType: 'text/plain; charset=utf-8'),
      );

  Future<void> deleteSubtitle(String id) => _dio.delete('/v1/files/$id/subtitle');
  String filePosterUrl(String id) => '${Env.apiBaseUrl}/v1/files/$id/poster';
  Future<Map<String, String>> authHeaders() async {
    final t = await accessToken();
    return {if (t != null) 'Authorization': 'Bearer $t'};
  }

  Future<List<Plan>> listPlans() async {
    final res = await _dio.get('/v1/plans');
    return ((res.data['plans'] as List?) ?? [])
        .map((e) => Plan.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  /// Reconcile this account against RevenueCat, server-side, and report whether
  /// the server now considers it premium.
  ///
  /// Sends no body on purpose: the server re-fetches RevenueCat's authoritative
  /// state with its secret key. Posting a client-supplied entitlement blob
  /// would let any signed-in user award themselves premium for free.
  Future<bool> syncBilling() async {
    final res = await _dio.post('/v1/billing/revenuecat/sync');
    return (res.data['premium'] as bool?) ?? false;
  }

  /// Server-side feature flags (ads + the billing kill-switch).
  Future<Map<String, dynamic>> serverConfig() async {
    final res = await _dio.get('/v1/config');
    return (res.data as Map).cast<String, dynamic>();
  }

  // ── Browse ───────────────────────────────────────────────────────────────
  Future<Listing> browse({String? folderId}) async {
    final res = await _dio.get('/v1/files',
        queryParameters: {if (folderId != null) 'folder': folderId});
    return Listing.fromJson(res.data as Map<String, dynamic>);
  }

  Future<List<FileItem>> _files(String path) async {
    final res = await _dio.get(path);
    return ((res.data['files'] as List?) ?? [])
        .map((e) => FileItem.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  /// Fetches a single file's metadata by id (e.g. to open a completed upload).
  Future<FileItem> getFile(String id) async {
    final res = await _dio.get('/v1/files/$id');
    return FileItem.fromJson((res.data as Map).cast<String, dynamic>());
  }

  Future<List<FileItem>> recentFiles() => _files('/v1/files/recent');
  Future<List<FileItem>> starredFiles() => _files('/v1/files/starred');

  /// All backed-up photos & videos across the account, for the Restore picker.
  Future<List<FileItem>> mediaFiles() => _files('/v1/files/media');

  /// Downloads a file's original bytes (with auth) for restoring to the device.
  Future<List<int>> downloadBytes(String id) async {
    final res = await _dio.get<List<int>>(
      '/v1/files/$id/content',
      options: Options(responseType: ResponseType.bytes),
    );
    return res.data ?? const [];
  }

  /// Downloads raw bytes from an arbitrary (already-authorized) URL — used to
  /// save a chat/channel video attachment to the device.
  Future<List<int>> downloadUrlBytes(String url, {Map<String, String>? headers}) async {
    final res = await _dio.get<List<int>>(
      url,
      options: Options(responseType: ResponseType.bytes, headers: headers),
    );
    return res.data ?? const [];
  }

  // A generous per-request receive timeout for large transfers. The base client
  // uses 30s (right for small JSON), which would abort a big file on a slow link.
  static const _transferTimeout = Duration(minutes: 20);

  /// Streams a file's bytes straight to [savePath] on disk instead of buffering
  /// the whole thing in RAM (a 1 GB video no longer needs 1 GB of heap). Use this
  /// for restores and media saves; keep [downloadBytes] only for small payloads.
  Future<void> downloadToFile(
    String id,
    String savePath, {
    void Function(int received, int total)? onReceiveProgress,
    CancelToken? cancelToken,
  }) async {
    // Ask for a direct-from-R2 URL (bytes bypass the box). A server that supports
    // it answers {direct:true, url}; otherwise {direct:false} and we proxy.
    try {
      final r = await _dio.get('/v1/files/$id/content',
          queryParameters: {'resolve': '1'}, cancelToken: cancelToken);
      if (r.data is Map) {
        final data = (r.data as Map).cast<String, dynamic>();
        final url = data['url'] as String?;
        if (data['direct'] == true && url != null) {
          await _raw.download(url, savePath,
              onReceiveProgress: onReceiveProgress,
              cancelToken: cancelToken,
              options: Options(receiveTimeout: _transferTimeout));
          return;
        }
      }
    } on DioException {
      /* resolve unsupported → fall through to the proxied path */
    }
    await _dio.download(
      '/v1/files/$id/content',
      savePath,
      onReceiveProgress: onReceiveProgress,
      cancelToken: cancelToken,
      options: Options(receiveTimeout: _transferTimeout),
    );
  }

  /// Resolves the best URL to play/download a file: a direct R2 URL when the
  /// server supports it (needs no auth), else the proxied endpoint plus the auth
  /// headers to send with it. [stream] picks the transcoded playback copy.
  Future<({String url, Map<String, String>? headers})> resolveMediaUrl(
    String id, {
    bool stream = false,
  }) async {
    final path = stream ? '/v1/files/$id/stream' : '/v1/files/$id/content';
    try {
      final r = await _dio.get(path, queryParameters: {'resolve': '1'});
      if (r.data is Map) {
        final data = (r.data as Map).cast<String, dynamic>();
        final url = data['url'] as String?;
        if (data['direct'] == true && url != null) {
          return (url: url, headers: null); // direct R2 URL, no bearer
        }
      }
    } on DioException {
      /* fall through to the proxied URL */
    }
    return (url: '${Env.apiBaseUrl}$path', headers: await authHeaders());
  }

  /// Resolves a scoped chat/channel attachment URL to a direct-from-R2 URL when
  /// the server can presign it — so the bytes stream straight from R2 instead of
  /// proxying through the box (big win for video streaming + downloads). Falls
  /// back to the proxied URL + auth headers when presigning isn't available.
  Future<({String url, Map<String, String>? headers})> resolveScopedMedia(String scopedUrl) async {
    // Already a direct object-storage URL: it carries its own signature, and
    // adding ours breaks it — a presigned request that also sends
    // Authorization is refused with a 400. Nor should our bearer ever be sent
    // to a host that is not ours.
    final parsed = Uri.tryParse(scopedUrl);
    if (parsed != null && parsed.hasAuthority && !scopedUrl.startsWith(Env.apiBaseUrl)) {
      return (url: scopedUrl, headers: null);
    }
    try {
      final u = Uri.parse(scopedUrl);
      final r = await _dio.get(u.path, queryParameters: {...u.queryParameters, 'resolve': '1'});
      if (r.data is Map) {
        final data = (r.data as Map).cast<String, dynamic>();
        if (data['direct'] == true && data['url'] != null) {
          return (url: data['url'] as String, headers: null); // direct R2, no bearer
        }
      }
    } on DioException {
      /* fall through to the proxied URL */
    }
    return (url: scopedUrl, headers: await authHeaders());
  }

  // Cache of resolved scoped-media targets, keyed by the canonical scoped URL.
  // Poster thumbnails scroll in and out of view constantly; without this, every
  // re-appearance would re-hit the box to re-presign. Entries expire well before
  // the 6h presign TTL so a cached direct URL is always still valid.
  final Map<String, ({String url, Map<String, String>? headers, DateTime exp})> _resolvedCache = {};

  /// [resolveScopedMedia] with a short-lived in-memory cache — for thumbnails
  /// that mount repeatedly (album mosaics, video-file cards) so they don't
  /// re-presign on every scroll.
  Future<({String url, Map<String, String>? headers})> resolveScopedMediaCached(String scopedUrl) async {
    final hit = _resolvedCache[scopedUrl];
    if (hit != null && hit.exp.isAfter(DateTime.now())) {
      return (url: hit.url, headers: hit.headers);
    }
    final r = await resolveScopedMedia(scopedUrl);
    _resolvedCache[scopedUrl] =
        (url: r.url, headers: r.headers, exp: DateTime.now().add(const Duration(hours: 5)));
    return r;
  }

  /// Same, for an arbitrary already-authorized URL (chat/channel attachments).
  ///
  /// Uses the bare [_raw] client (no auth interceptor), not [_dio]. A resolved
  /// attachment URL is EITHER a presigned R2 URL (no [headers]) or the proxied
  /// API URL (with a bearer in [headers]). Routing it through [_dio] would make
  /// the interceptor add an Authorization header to the presigned R2 request —
  /// which R2 rejects (only one auth mechanism allowed), so every direct-from-R2
  /// chat/channel download failed. [_raw] sends exactly the [headers] given, so
  /// the R2 URL stays unsigned-header and the proxied URL carries its bearer.
  Future<void> downloadUrlToFile(
    String url,
    String savePath, {
    Map<String, String>? headers,
    void Function(int received, int total)? onReceiveProgress,
    CancelToken? cancelToken,
  }) async {
    await _raw.download(
      url,
      savePath,
      onReceiveProgress: onReceiveProgress,
      cancelToken: cancelToken,
      options: Options(headers: headers, receiveTimeout: _transferTimeout),
    );
  }

  /// Recycle-bin contents: top-level deleted files + deleted folders.
  Future<({List<FileItem> files, List<Folder> folders})> trash() async {
    final res = await _dio.get('/v1/files/trash');
    final files = ((res.data['files'] as List?) ?? [])
        .map((e) => FileItem.fromJson(e as Map<String, dynamic>))
        .toList();
    final folders = ((res.data['folders'] as List?) ?? [])
        .map((e) => Folder.fromJson(e as Map<String, dynamic>))
        .toList();
    return (files: files, folders: folders);
  }

  Future<Folder> createFolder(String name, {String? parentId}) async {
    final res = await _dio.post('/v1/folders', data: {'name': name, 'parent_id': parentId});
    return Folder.fromJson(res.data as Map<String, dynamic>);
  }

  Future<void> starFile(String id, bool starred) =>
      _dio.patch('/v1/files/$id/star', data: {'starred': starred});

  Future<void> deleteFile(String id) => _dio.delete('/v1/files/$id');

  // ── Upload (the backup pipeline) ───────────────────────────────────────────
  Future<FileItem> uploadFile({
    required File file,
    String? folderId,
    String? name,
    ProgressCallback? onSendProgress,
    CancelToken? cancelToken,
  }) async {
    final fileName = name ?? file.path.split('/').last;
    final form = FormData.fromMap({
      'file': await MultipartFile.fromFile(file.path, filename: fileName),
    });
    final res = await _dio.post(
      '/v1/uploads/direct',
      queryParameters: {if (folderId != null) 'folder': folderId, 'name': fileName},
      data: form,
      onSendProgress: onSendProgress,
      cancelToken: cancelToken,
      // A big file streams for minutes and the server then hashes + commits it;
      // the base client's 30s receive timeout would abort that. Use the same
      // generous window as the resumable R2 path and downloads.
      options: Options(sendTimeout: _transferTimeout, receiveTimeout: _transferTimeout),
    );
    return FileItem.fromJson(res.data['file'] as Map<String, dynamic>);
  }

  // A bare Dio with NO auth interceptor. Presigned R2 PUT/GET URLs must not carry
  // our bearer token — S3/R2 reject a presigned request that also has an
  // Authorization header (only one auth mechanism is allowed).
  Dio? _rawDio;
  Dio get _raw => _rawDio ??= Dio(BaseOptions(
        connectTimeout: const Duration(seconds: 20),
        sendTimeout: _transferTimeout,
        receiveTimeout: _transferTimeout,
      ));

  /// Direct-to-R2 upload. The client passes the file's [sha256] + [size]; the
  /// server either instant-links existing content (no transfer, the dedup case)
  /// or hands back a presigned PUT URL the bytes stream straight to — bypassing
  /// this API box entirely. Commit then verifies the hash server-side and records
  /// the blob + file. Falls back to the multipart [uploadFile] path when the
  /// server can't presign (dev/local). Returns the created/linked file.
  Future<FileItem> uploadResumable({
    required File file,
    required String sha256,
    required int size,
    required String name,
    String? folderId,
    bool backup = false,
    ProgressCallback? onSendProgress,
    CancelToken? cancelToken,
  }) async {
    final pres = await _dio.post('/v1/uploads/presign', data: {
      'sha256': sha256,
      'size_bytes': size,
      'name': name,
      'folder_id': folderId,
      'backup': backup,
    }, cancelToken: cancelToken);
    final pd = (pres.data as Map).cast<String, dynamic>();

    // Content already on the server → instant dedup link, no transfer.
    if (pd['exists'] == true && pd['file'] != null) {
      onSendProgress?.call(size, size);
      return FileItem.fromJson((pd['file'] as Map).cast<String, dynamic>());
    }
    // Backend can't presign (local/dev) → multipart fallback through the box.
    final putUrl = pd['put_url'] as String?;
    if (pd['use_direct'] == true || putUrl == null) {
      return uploadFile(file: file, name: name, folderId: folderId, onSendProgress: onSendProgress, cancelToken: cancelToken);
    }
    // Stream the bytes straight to R2 with the clean (no-bearer) client.
    await _raw.put(
      putUrl,
      data: file.openRead(),
      options: Options(
        headers: {Headers.contentLengthHeader: size},
        contentType: 'application/octet-stream',
      ),
      onSendProgress: onSendProgress,
      cancelToken: cancelToken,
    );
    // Finalise: server confirms the object landed, verifies its hash, records it.
    // Hash-verifying a multi-hundred-MB object can take well over the base 30s
    // receive window, so allow the full transfer timeout here too.
    final commit = await _dio.post('/v1/uploads/commit', data: {
      'sha256': sha256,
      'size_bytes': size,
      'name': name,
      'folder_id': folderId,
      'backup': backup,
    }, cancelToken: cancelToken, options: Options(receiveTimeout: _transferTimeout));
    return FileItem.fromJson((commit.data['file'] as Map).cast<String, dynamic>());
  }

  /// Uploads [files] one at a time through [uploadFile] (the existing
  /// direct-upload + dedup endpoint). [onFileProgress] reports per-file progress
  /// as (index, sent, total). Each file is awaited sequentially so progress and
  /// server-side dedup stay deterministic; the returned list preserves order.
  /// Throws on the first failure — callers that need per-file resilience (e.g.
  /// the upload queue) should loop [uploadFile] themselves instead.
  Future<List<FileItem>> uploadFiles(
    List<File> files, {
    String? folderId,
    void Function(int index, int sent, int total)? onFileProgress,
  }) async {
    final out = <FileItem>[];
    for (var i = 0; i < files.length; i++) {
      final item = await uploadFile(
        file: files[i],
        folderId: folderId,
        onSendProgress: onFileProgress == null ? null : (s, t) => onFileProgress(i, s, t),
      );
      out.add(item);
    }
    return out;
  }

  /// Hash-first instant upload: if the content already exists, no transfer.
  Future<Map<String, dynamic>> uploadProbe({
    required String sha256,
    required int size,
    required String name,
    String? folderId,
  }) async {
    final res = await _dio.post('/v1/uploads/probe',
        data: {'sha256': sha256, 'size_bytes': size, 'name': name, 'folder_id': folderId});
    return res.data as Map<String, dynamic>;
  }

  /// Incremental backup: given a batch of content hashes, returns the subset the
  /// user already has backed up (so the client can skip them in one round-trip
  /// instead of probing each file). Empty input → empty result.
  Future<Set<String>> checkBatch(List<String> sha256s, {bool backup = false}) async {
    if (sha256s.isEmpty) return <String>{};
    final res = await _dio.post('/v1/uploads/check-batch', data: {'sha256s': sha256s, 'backup': backup});
    return ((res.data['have'] as List?) ?? const []).map((e) => e.toString()).toSet();
  }

  /// Explicit "Remove from backup": drops a file from the permanent vault. If the
  /// file is only in the vault (deleted from Files) the server purges it + refunds
  /// storage; if it's still live in Files it just leaves the vault.
  Future<void> removeFromBackup(String id) => _dio.delete('/v1/files/$id/backup');

  /// Public app-version gate (no auth). Short timeout so a slow/unreachable
  /// server never delays boot; callers must treat any throw as "no gate".
  Future<Map<String, dynamic>> getVersion() async {
    final res = await Dio(BaseOptions(
      baseUrl: Env.apiBaseUrl,
      connectTimeout: const Duration(seconds: 4),
      receiveTimeout: const Duration(seconds: 4),
    )).get('/v1/version');
    return (res.data as Map).cast<String, dynamic>();
  }

  // ── Sharing ────────────────────────────────────────────────────────────────
  Future<ShareView> getShare(String token) async {
    final res = await _dio.get('/v1/shares/$token');
    return ShareView.fromJson(res.data as Map<String, dynamic>);
  }

  /// Save-to-ByteBox: copies a shared file into the caller's account (the
  /// growth loop). Returns the new file.
  Future<FileItem> saveShare(String token) async {
    final res = await _dio.post('/v1/shares/$token/save');
    return FileItem.fromJson(res.data['file'] as Map<String, dynamic>);
  }

  Future<List<ShareSummary>> listShares() async {
    final res = await _dio.get('/v1/shares');
    return ((res.data['shares'] as List?) ?? [])
        .map((e) => ShareSummary.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  /// Creates a share link for a [fileId] OR a [folderId] (the backend accepts
  /// either). Exactly one should be set.
  Future<String> createShare({
    String? fileId,
    String? folderId,
    String permission = 'download',
    int expiresDays = 0,
    String? password,
    int? maxDownloads,
  }) async {
    final res = await _dio.post('/v1/shares', data: {
      if (fileId != null) 'file_id': fileId,
      if (folderId != null) 'folder_id': folderId,
      'permission': permission,
      'expires_days': expiresDays,
      'password': password ?? '',
      // Backend accepts max_downloads. Omit when null so a bare share keeps the
      // old "unlimited downloads" behavior.
      if (maxDownloads != null && maxDownloads > 0) 'max_downloads': maxDownloads,
    });
    return res.data['url'] as String;
  }

  // ── File & folder operations ───────────────────────────────────────────────
  Future<FileItem> renameFile(String id, String name) async {
    final res = await _dio.patch('/v1/files/$id', data: {'name': name});
    return FileItem.fromJson(res.data as Map<String, dynamic>);
  }

  /// Moves a file to [folderId], or to the root when [folderId] is null.
  Future<FileItem> moveFile(String id, {String? folderId}) async {
    final res = await _dio.patch('/v1/files/$id',
        data: folderId == null ? {'to_root': true} : {'folder_id': folderId});
    return FileItem.fromJson(res.data as Map<String, dynamic>);
  }

  Future<FileItem> copyFile(String id) async {
    final res = await _dio.post('/v1/files/$id/copy');
    return FileItem.fromJson(res.data as Map<String, dynamic>);
  }

  Future<void> restoreFile(String id) => _dio.post('/v1/files/$id/restore');

  Future<void> deleteForever(String id) =>
      _dio.delete('/v1/files/$id', queryParameters: {'permanent': '1'});

  Future<int> emptyTrash() async {
    final res = await _dio.post('/v1/files/trash/empty');
    return (res.data['purged'] as num?)?.toInt() ?? 0;
  }

  Future<Folder> renameFolder(String id, String name) async {
    final res = await _dio.patch('/v1/folders/$id', data: {'name': name});
    return Folder.fromJson(res.data as Map<String, dynamic>);
  }

  Future<Folder> moveFolder(String id, {String? parentId}) async {
    final res = await _dio.patch('/v1/folders/$id',
        data: parentId == null ? {'to_root': true} : {'parent_id': parentId});
    return Folder.fromJson(res.data as Map<String, dynamic>);
  }

  Future<void> deleteFolder(String id) => _dio.delete('/v1/folders/$id');

  /// Permanently delete a trashed folder + its whole subtree (recycle bin).
  Future<void> deleteFolderPermanent(String id) =>
      _dio.delete('/v1/folders/$id', queryParameters: {'permanent': 1});

  /// Live username availability (while typing). available=true means free to use.
  Future<({bool available, bool valid, String? reason})> checkUsername(String u) async {
    final res = await _dio.get('/v1/users/check-username', queryParameters: {'u': u});
    final m = (res.data as Map).cast<String, dynamic>();
    return (available: m['available'] == true, valid: m['valid'] == true, reason: m['reason'] as String?);
  }

  // ── Search ─────────────────────────────────────────────────────────────────
  Future<List<FileItem>> searchFiles({
    String q = '',
    String? kind,
    DateTime? from,
    DateTime? to,
    int? minSize,
    int? maxSize,
  }) async {
    final res = await _dio.get('/v1/files/search', queryParameters: {
      if (q.isNotEmpty) 'q': q,
      if (kind != null && kind.isNotEmpty) 'kind': kind,
      if (from != null) 'from': from.toUtc().toIso8601String(),
      if (to != null) 'to': to.toUtc().toIso8601String(),
      if (minSize != null && minSize > 0) 'min_size': minSize,
      if (maxSize != null && maxSize > 0) 'max_size': maxSize,
    });
    return ((res.data['files'] as List?) ?? [])
        .map((e) => FileItem.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  Future<DuplicateReport> duplicates() async {
    final res = await _dio.get('/v1/files/duplicates');
    return DuplicateReport.fromJson(res.data as Map<String, dynamic>);
  }

  // ── Sharing controls ───────────────────────────────────────────────────────
  Future<void> revokeShare(String token) => _dio.delete('/v1/shares/$token');

  // ── Notifications ──────────────────────────────────────────────────────────
  Future<({List<AppNotification> items, int unread})> notifications({int limit = 50}) async {
    final res = await _dio.get('/v1/notifications', queryParameters: {'limit': limit});
    final items = ((res.data['notifications'] as List?) ?? [])
        .map((e) => AppNotification.fromJson(e as Map<String, dynamic>))
        .toList();
    return (items: items, unread: (res.data['unread'] as num?)?.toInt() ?? 0);
  }

  Future<int> unreadCount() async {
    try {
      final res = await _dio.get('/v1/notifications/unread');
      return (res.data['unread'] as num?)?.toInt() ?? 0;
    } catch (_) {
      return 0;
    }
  }

  Future<void> markNotificationRead(String id) => _dio.patch('/v1/notifications/$id/read');
  Future<void> markAllNotificationsRead() => _dio.post('/v1/notifications/read_all');

  // ── Referrals ──────────────────────────────────────────────────────────────
  Future<ReferralStats> referralStats() async {
    final res = await _dio.get('/v1/referrals');
    return ReferralStats.fromJson(res.data as Map<String, dynamic>);
  }

  // ── Account self-service ───────────────────────────────────────────────────
  Future<void> changePassword(String current, String next) =>
      _dio.post('/v1/me/password', data: {'current_password': current, 'new_password': next});

  Future<User> updateProfile({String? displayName, String? avatarUrl, String? username}) async {
    final res = await _dio.patch('/v1/me', data: {
      if (displayName != null) 'display_name': displayName,
      if (avatarUrl != null) 'avatar_url': avatarUrl,
      if (username != null) 'username': username,
    });
    return User.fromJson(res.data as Map<String, dynamic>);
  }

  Future<void> deleteNotification(String id) => _dio.delete('/v1/notifications/$id');
  Future<void> clearNotifications() => _dio.delete('/v1/notifications');

  Future<void> restoreFolder(String id) => _dio.post('/v1/folders/$id/restore');

  Future<User> uploadAvatar(File file) async {
    final form = FormData.fromMap({
      'file': await MultipartFile.fromFile(file.path, filename: file.path.split('/').last),
    });
    final res = await _dio.post('/v1/me/avatar', data: form);
    return User.fromJson(res.data as Map<String, dynamic>);
  }

  Future<List<SessionInfo>> listSessions() async {
    final res = await _dio.get('/v1/me/sessions');
    return ((res.data['sessions'] as List?) ?? [])
        .map((e) => SessionInfo.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  Future<void> revokeSession(String id) => _dio.delete('/v1/me/sessions/$id');
  Future<void> revokeAllSessions() => _dio.post('/v1/me/sessions/revoke_all');

  // ── Chat + Channels ─────────────────────────────────────────────────────────
  /// The realtime WebSocket endpoint (http→ws, https→wss).
  String wsUrl() => '${Env.apiBaseUrl.replaceFirst('http', 'ws')}/v1/ws';

  /// Membership-authorized URLs for chat/channel attachments (need authHeaders()).
  String conversationFileUrl(String convId, String fileId) =>
      '${Env.apiBaseUrl}/v1/conversations/$convId/files/$fileId';
  String channelFileUrl(String chId, String fileId, {bool download = false}) =>
      '${Env.apiBaseUrl}/v1/channels/$chId/files/$fileId${download ? '?dl=1' : ''}';
  // Video poster thumbnails for chat/channel attachments (membership-authorized,
  // served by the transcode worker). 404 until the poster is generated.
  String conversationPosterUrl(String convId, String fileId) =>
      '${Env.apiBaseUrl}/v1/conversations/$convId/files/$fileId/poster';
  String channelPosterUrl(String chId, String fileId) =>
      '${Env.apiBaseUrl}/v1/channels/$chId/files/$fileId/poster';

  Future<UserLite> lookupUser(String q) async {
    final res = await _dio.get('/v1/users/lookup', queryParameters: {'q': q});
    return UserLite.fromJson(res.data as Map<String, dynamic>);
  }

  /// Online / last-seen for a user (chat thread header). last_seen is unix secs.
  Future<({bool online, DateTime? lastSeen})> userPresence(String userId) async {
    final res = await _dio.get('/v1/users/$userId/presence');
    final m = res.data as Map<String, dynamic>;
    final ls = m['last_seen'];
    return (
      online: m['online'] == true,
      lastSeen: ls is int ? DateTime.fromMillisecondsSinceEpoch(ls * 1000) : null,
    );
  }

  Future<List<Conversation>> listConversations() async {
    final res = await _dio.get('/v1/conversations');
    return ((res.data['conversations'] as List?) ?? [])
        .map((e) => Conversation.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  Future<Conversation> createConversation({required List<String> userIds, String? title}) async {
    final res = await _dio.post('/v1/conversations', data: {
      'user_ids': userIds,
      if (title != null && title.isNotEmpty) 'title': title,
    });
    return Conversation.fromJson(res.data as Map<String, dynamic>);
  }

  /// Gets-or-creates the caller's Saved Messages self-conversation.
  Future<Conversation> savedMessages() async {
    final res = await _dio.post('/v1/conversations/saved');
    return Conversation.fromJson(res.data as Map<String, dynamic>);
  }

  Future<List<Message>> listMessages(String convId, {int before = 0}) async {
    final res = await _dio.get('/v1/conversations/$convId/messages',
        queryParameters: {if (before > 0) 'before': before});
    return ((res.data['messages'] as List?) ?? [])
        .map((e) => Message.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  Future<Message> sendMessage(String convId,
      {String body = '',
      String? fileId,
      List<String>? fileIds,
      String? replyToId,
      String kind = 'text',
      Map<String, dynamic>? meta}) async {
    final ids = fileIds ?? (fileId != null ? [fileId] : const <String>[]);
    final res = await _dio.post('/v1/conversations/$convId/messages', data: {
      'body': body,
      // Old-server compat: a single file uses file_id; an album uses file_ids.
      if (ids.length == 1) 'file_id': ids.first,
      if (ids.length > 1) 'file_ids': ids,
      if (replyToId != null) 'reply_to_id': replyToId,
      if (kind != 'text') 'kind': kind,
      if (meta != null) 'meta': meta,
    });
    return Message.fromJson(res.data as Map<String, dynamic>);
  }

  /// Casts (or moves) the caller's vote on a poll message; returns the new tally.
  Future<PollState> voteMessagePoll(String convId, String messageId, int option) async {
    final res = await _dio.post('/v1/conversations/$convId/messages/$messageId/vote', data: {'option': option});
    return PollState.fromJson(res.data as Map<String, dynamic>);
  }

  /// Moves a live-location message's pin, or ends the share with [stop]. The
  /// server fans the updated message to members as a `message_edited` event.
  Future<Message> updateLiveLocation(String convId, String messageId, {double? lat, double? lng, bool stop = false}) async {
    final res = await _dio.post('/v1/conversations/$convId/messages/$messageId/live', data: {
      if (lat != null) 'lat': lat,
      if (lng != null) 'lng': lng,
      if (stop) 'stop': true,
    });
    return Message.fromJson(res.data as Map<String, dynamic>);
  }

  // ── Message actions (reply is on sendMessage; the rest here) ─────────────────
  Future<Message> forwardMessage(String toConvId, String messageId) async {
    final res = await _dio.post('/v1/conversations/$toConvId/forward', data: {'message_id': messageId});
    return Message.fromJson(res.data as Map<String, dynamic>);
  }

  Future<Message> editMessage(String convId, String messageId, String body) async {
    final res = await _dio.patch('/v1/conversations/$convId/messages/$messageId', data: {'body': body});
    return Message.fromJson(res.data as Map<String, dynamic>);
  }

  Future<void> deleteMessage(String convId, String messageId) =>
      _dio.delete('/v1/conversations/$convId/messages/$messageId');

  Future<void> pinMessage(String convId, String messageId) =>
      _dio.post('/v1/conversations/$convId/messages/$messageId/pin');

  Future<void> unpinMessage(String convId, String messageId) =>
      _dio.delete('/v1/conversations/$convId/messages/$messageId/pin');

  Future<List<Message>> listPins(String convId) async {
    final res = await _dio.get('/v1/conversations/$convId/pins');
    return ((res.data['pins'] as List?) ?? [])
        .map((e) => Message.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  // ── Group management: invite links + member/role admin ──────────────────────
  Future<String> createGroupInvite(String convId) async {
    final res = await _dio.post('/v1/conversations/$convId/invites', data: {});
    return res.data['url'] as String;
  }

  Future<String> joinGroupByToken(String token) async {
    final res = await _dio.post('/v1/conversations/join', data: {'token': token});
    return res.data['conversation_id'] as String;
  }

  Future<void> addGroupMember(String convId, String userId) =>
      _dio.post('/v1/conversations/$convId/members', data: {'user_id': userId});

  /// Owner deletes a whole group (also the owner's only way to "leave").
  Future<void> deleteConversation(String convId) => _dio.delete('/v1/conversations/$convId');
  Future<void> clearConversationHistory(String convId) => _dio.post('/v1/conversations/$convId/clear');

  Future<void> removeGroupMember(String convId, String userId) =>
      _dio.delete('/v1/conversations/$convId/members/$userId');

  Future<void> setGroupMemberRole(String convId, String userId, String role) =>
      _dio.post('/v1/conversations/$convId/members/$userId/role', data: {'role': role});

  // ── Chat management: pin / archive a conversation + in-chat search ───────────
  Future<void> pinConversation(String convId, bool pinned) => pinned
      ? _dio.post('/v1/conversations/$convId/pin')
      : _dio.delete('/v1/conversations/$convId/pin');

  /// Runs an IDEMPOTENT request, retrying a few times on transient network/server
  /// hiccups (timeouts, dropped connections, 5xx). Safe only where a re-send does
  /// no harm — archive/pin-style toggles. This fixes the "it says it failed but a
  /// refresh shows it worked" case: the server committed the change (returning
  /// 204) but the response was lost in transit, so the first attempt threw; the
  /// retry re-sends and gets a clean 204.
  Future<T> _idempotentRetry<T>(Future<T> Function() send) async {
    const maxAttempts = 3;
    for (var n = 1;; n++) {
      try {
        return await send();
      } on DioException catch (e) {
        final transient = e.type == DioExceptionType.connectionTimeout ||
            e.type == DioExceptionType.sendTimeout ||
            e.type == DioExceptionType.receiveTimeout ||
            e.type == DioExceptionType.connectionError ||
            (e.response?.statusCode ?? 0) >= 500;
        if (n >= maxAttempts || !transient) rethrow;
        await Future.delayed(Duration(milliseconds: 400 * n));
      }
    }
  }

  Future<void> archiveConversation(String convId, bool archived) => _idempotentRetry(() => archived
      ? _dio.post('/v1/conversations/$convId/archive')
      : _dio.delete('/v1/conversations/$convId/archive'));

  Future<List<Message>> searchConversationMessages(String convId, String q) async {
    final res = await _dio.get('/v1/conversations/$convId/messages/search', queryParameters: {'q': q});
    return ((res.data['messages'] as List?) ?? [])
        .map((e) => Message.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  /// Toggle a reaction on a message; returns the message's new reaction tally.
  Future<List<Reaction>> reactMessage(String convId, String messageId, String emoji) async {
    final res = await _dio.post('/v1/conversations/$convId/messages/$messageId/react', data: {'emoji': emoji});
    return Reaction.listFrom((res.data as Map<String, dynamic>)['reactions']);
  }

  /// Toggle a reaction on a channel post; returns the post's new reaction tally.
  Future<List<Reaction>> reactPost(String channelId, String postId, String emoji) async {
    final res = await _dio.post('/v1/channels/$channelId/posts/$postId/react', data: {'emoji': emoji});
    return Reaction.listFrom((res.data as Map<String, dynamic>)['reactions']);
  }

  // ── Contacts + block list (relationships) ────────────────────────────────────
  Future<List<RelationUser>> listContacts() async {
    final res = await _dio.get('/v1/contacts');
    return ((res.data['contacts'] as List?) ?? [])
        .map((e) => RelationUser.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  Future<void> addContact(String userId, {String? alias}) => _dio.post('/v1/contacts', data: {
        'user_id': userId,
        if (alias != null && alias.trim().isNotEmpty) 'alias': alias.trim(),
      });
  Future<void> removeContact(String userId) => _dio.delete('/v1/contacts/$userId');

  /// Telegram-style contact sync: sends phone-book entries ({phone, name}),
  /// gets back the ones registered on ByteBox. Matches are auto-saved as
  /// contacts server-side with the phone-book name as alias.
  Future<List<PublicUser>> matchContacts(List<Map<String, String>> contacts) async {
    final res = await _dio.post('/v1/contacts/match', data: {'contacts': contacts});
    return ((res.data['matched'] as List?) ?? [])
        .map((e) => PublicUser.fromJson((e as Map).cast<String, dynamic>()))
        .toList();
  }

  Future<List<RelationUser>> listBlocks() async {
    final res = await _dio.get('/v1/blocks');
    return ((res.data['blocked'] as List?) ?? [])
        .map((e) => RelationUser.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  Future<void> blockUser(String userId) => _dio.post('/v1/blocks', data: {'user_id': userId});
  Future<void> unblockUser(String userId) => _dio.delete('/v1/blocks/$userId');

  // ── Add friends / connect ──────────────────────────────────────────────────

  // ── Privacy settings ────────────────────────────────────────────────────────
  Future<PrivacySettings> getPrivacy() async {
    final res = await _dio.get('/v1/me/privacy');
    return PrivacySettings.fromJson((res.data as Map).cast<String, dynamic>());
  }

  Future<PrivacySettings> updatePrivacy(Map<String, dynamic> changes) async {
    final res = await _dio.put('/v1/me/privacy', data: changes);
    return PrivacySettings.fromJson((res.data as Map).cast<String, dynamic>());
  }

  // ── Notification settings ───────────────────────────────────────────────────

  /// Whether the recurring "what's new in Channels" push is on for this user.
  /// Claims the one-time +5 GB bonus for enabling notifications. Idempotent —
  /// the server's primary key makes replays report already_claimed. Returns
  /// true when the account has the bonus (granted now or before).
  Future<bool> claimPushBonus() async {
    final res = await _dio.post('/v1/me/push-bonus');
    final m = res.data as Map;
    return (m['granted'] == true) || (m['already_claimed'] == true);
  }

  Future<bool> getChannelUpdatesEnabled() async {
    final res = await _dio.get('/v1/me/notification-prefs');
    return ((res.data as Map)['channel_updates'] as bool?) ?? true;
  }

  Future<bool> setChannelUpdatesEnabled(bool enabled) async {
    final res = await _dio.put('/v1/me/notification-prefs', data: {'channel_updates': enabled});
    return ((res.data as Map)['channel_updates'] as bool?) ?? enabled;
  }

  /// Resolves a single user's public profile + relation (used after a QR scan).
  Future<PublicUser> getUserProfile(String id) async {
    final res = await _dio.get('/v1/users/$id');
    return PublicUser.fromJson((res.data as Map).cast<String, dynamic>());
  }

  /// Files shared in a conversation, newest first (user-profile Media tab).
  Future<List<FileItem>> conversationMedia(String convId) async {
    final res = await _dio.get('/v1/conversations/$convId/media');
    return ((res.data['files'] as List?) ?? [])
        .map((e) => FileItem.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  /// Groups the caller shares with [userId] (user-profile "groups in common").
  Future<List<({String id, String title, int memberCount})>> mutualGroups(String userId) async {
    final res = await _dio.get('/v1/users/$userId/mutual-groups');
    return ((res.data['groups'] as List?) ?? []).map((e) {
      final m = (e as Map).cast<String, dynamic>();
      return (id: m['id'] as String, title: (m['title'] as String?) ?? 'Group', memberCount: (m['member_count'] as int?) ?? 0);
    }).toList();
  }

  /// Toggle push mute for a conversation (DM/group).
  Future<void> muteConversation(String convId, bool muted) =>
      _dio.post('/v1/conversations/$convId/mute', data: {'muted': muted});

  /// Searches users by @username, exact email, exact phone, or fuzzy name.
  Future<List<PublicUser>> searchUsers(String q) async {
    final res = await _dio.get('/v1/users/search', queryParameters: {'q': q});
    return ((res.data['users'] as List?) ?? [])
        .map((e) => PublicUser.fromJson((e as Map).cast<String, dynamic>()))
        .toList();
  }

  /// Discoverable users you don't know yet (no relationship, no direct chat),
  /// most-recently-active first. Powers the Suggested section on the Chats tab.
  Future<List<PublicUser>> suggestedUsers({int limit = 20, int offset = 0}) async {
    final res = await _dio.get('/v1/users/suggested', queryParameters: {'limit': limit, 'offset': offset});
    return ((res.data['users'] as List?) ?? [])
        .map((e) => PublicUser.fromJson((e as Map).cast<String, dynamic>()))
        .toList();
  }

  /// Sends a connection request. Returns the resulting status
  /// ('requested' or 'accepted' when the peer had already requested you).
  Future<String> sendContactRequest(String userId, {String? message}) async {
    final res = await _dio.post('/v1/contacts/requests', data: {
      'user_id': userId,
      if (message != null && message.trim().isNotEmpty) 'message': message.trim(),
    });
    return (res.data['status'] as String?) ?? 'requested';
  }

  Future<List<ContactRequest>> listContactRequests({bool outgoing = false}) async {
    final res = await _dio.get('/v1/contacts/requests',
        queryParameters: {if (outgoing) 'direction': 'outgoing'});
    return ((res.data['requests'] as List?) ?? [])
        .map((e) => ContactRequest.fromJson((e as Map).cast<String, dynamic>()))
        .toList();
  }

  Future<void> acceptContactRequest(String id) => _dio.post('/v1/contacts/requests/$id/accept');
  Future<void> rejectContactRequest(String id) => _dio.post('/v1/contacts/requests/$id/reject');
  Future<void> cancelContactRequest(String id) => _dio.delete('/v1/contacts/requests/$id');

  Future<void> reportUser({String? userId, String? messageId, String reason = '', String details = ''}) =>
      _dio.post('/v1/reports', data: {
        if (userId != null) 'target_user_id': userId,
        if (messageId != null) 'target_message_id': messageId,
        'reason': reason,
        'details': details,
      });

  Future<void> markConversationRead(String convId, int seq) =>
      _dio.post('/v1/conversations/$convId/read', data: {'seq': seq});

  Future<List<Channel>> listChannels({bool discover = false}) async {
    final res = await _dio.get('/v1/channels', queryParameters: {if (discover) 'discover': '1'});
    return ((res.data['channels'] as List?) ?? [])
        .map((e) => Channel.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  /// Owner deletes a channel for everyone.
  Future<void> deleteChannel(String id) => _dio.delete('/v1/channels/$id');

  Future<Channel> createChannel({required String title, String about = '', String? handle, String visibility = 'public'}) async {
    final res = await _dio.post('/v1/channels', data: {
      'title': title,
      'about': about,
      if (handle != null && handle.isNotEmpty) 'handle': handle,
      'visibility': visibility,
    });
    return Channel.fromJson(res.data as Map<String, dynamic>);
  }

  Future<Channel> getChannel(String id) async {
    final res = await _dio.get('/v1/channels/$id');
    return Channel.fromJson(res.data as Map<String, dynamic>);
  }

  /// Sets a channel's type + public link after creation (create-early flow).
  Future<Channel> updateChannelType({required String id, required String visibility, String? handle}) async {
    final res = await _dio.patch('/v1/channels/$id', data: {
      'visibility': visibility,
      if (handle != null) 'handle': handle,
    });
    return Channel.fromJson(res.data as Map<String, dynamic>);
  }

  /// Renames / re-describes a channel (owner/admin edit screen). Only the
  /// provided fields change.
  Future<Channel> updateChannelInfo(String id, {String? title, String? about}) async {
    final res = await _dio.patch('/v1/channels/$id', data: {
      if (title != null) 'title': title,
      if (about != null) 'about': about,
    });
    return Channel.fromJson(res.data as Map<String, dynamic>);
  }

  /// Sets the channel's auto-delete window in seconds (0 = off).
  Future<Channel> updateChannelAutoDelete(String id, int seconds) async {
    final res = await _dio.patch('/v1/channels/$id', data: {'auto_delete_seconds': seconds});
    return Channel.fromJson(res.data as Map<String, dynamic>);
  }

  /// Live availability check for a public channel link. Returns (available, reason).
  Future<({bool available, String? reason})> checkChannelHandle(String handle) async {
    final res = await _dio.get('/v1/channels/check-handle', queryParameters: {'handle': handle});
    return (available: res.data['available'] == true, reason: res.data['reason'] as String?);
  }

  /// Directly adds subscribers to a channel (owner/admin), Telegram-style.
  /// Returns the number newly added.
  Future<int> addChannelMembers(String id, List<String> userIds) async {
    final res = await _dio.post('/v1/channels/$id/members', data: {'user_ids': userIds});
    return (res.data['added'] as num?)?.toInt() ?? 0;
  }

  Future<void> subscribeChannel(String id) => _dio.post('/v1/channels/$id/subscribe');

  /// Leaves a channel (member only; the owner must delete instead).
  Future<void> unsubscribeChannel(String id) => _dio.post('/v1/channels/$id/unsubscribe');

  /// Mutes/unmutes push notifications for a channel (Telegram-style).
  Future<void> setChannelMuted(String id, bool muted) =>
      _dio.post('/v1/channels/$id/mute', data: {'muted': muted});

  /// Advances the caller's read cursor to the channel's newest post, clearing
  /// its unread badge in the Channels list. Fire-and-forget from the channel
  /// screen; idempotent server-side.
  Future<void> markChannelRead(String id) =>
      _idempotentRetry(() => _dio.post('/v1/channels/$id/read'));

  /// Reports posts the user actually saw, so view counts stop reading 0.
  /// Deduped per (post, user) server-side, so re-sending is harmless.
  Future<void> recordPostViews(String channelId, List<String> postIds) =>
      _dio.post('/v1/channels/$channelId/posts/views', data: {'post_ids': postIds});

  /// Archives / unarchives a channel for the caller (moves it in/out of the
  /// "Archived Channels" section).
  Future<void> setChannelArchived(String id, bool archived) => _idempotentRetry(
      () => _dio.post('/v1/channels/$id/archive', data: {'archived': archived}));

  /// Channel statistics (admin): subscribers/posts/views/shares/comments +
  /// top posts. Returned as a raw map.
  Future<Map<String, dynamic>> channelStats(String id) async {
    final res = await _dio.get('/v1/channels/$id/stats');
    return (res.data as Map).cast<String, dynamic>();
  }

  /// Recent admin actions for a channel (admin). Each item: action, target,
  /// actor_name, created_at.
  Future<List<Map<String, dynamic>>> channelAdminLog(String id) async {
    final res = await _dio.get('/v1/channels/$id/admin-log');
    final list = (res.data['actions'] as List?) ?? const [];
    return list.map((e) => (e as Map).cast<String, dynamic>()).toList();
  }

  Future<List<ChannelPost>> listChannelPosts(String id, {int before = 0}) async {
    final res = await _dio.get('/v1/channels/$id/posts', queryParameters: {if (before > 0) 'before': before});
    return ((res.data['posts'] as List?) ?? [])
        .map((e) => ChannelPost.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  Future<ChannelPost> createChannelPost(String id,
      {String body = '', String? fileId, List<String>? fileIds, String kind = 'text', Map<String, dynamic>? meta}) async {
    final ids = fileIds ?? (fileId != null ? [fileId] : const <String>[]);
    final res = await _dio.post('/v1/channels/$id/posts', data: {
      'body': body,
      // Old-server compat: a single file uses file_id; an album uses file_ids.
      if (ids.length == 1) 'file_id': ids.first,
      if (ids.length > 1) 'file_ids': ids,
      if (kind != 'text') 'kind': kind,
      if (meta != null) 'meta': meta,
    });
    return ChannelPost.fromJson(res.data as Map<String, dynamic>);
  }

  /// Casts (or moves) the caller's vote on a poll post; returns the new tally.
  Future<PollState> votePoll(String channelId, String postId, int option) async {
    final res = await _dio.post('/v1/channels/$channelId/posts/$postId/vote', data: {'option': option});
    return PollState.fromJson(res.data as Map<String, dynamic>);
  }

  // ── Channel management: invites · pin · share · search · roles ───────────────
  /// Mints a shareable invite link (needs the "invite" permission).
  ///
  /// [maxUses] 0 = unlimited. [expiresInHours] 0 = never expires; it is a
  /// duration, not a timestamp, so the server's clock decides when the link
  /// dies rather than the handset's.
  Future<String> createChannelInvite(
    String id, {
    int maxUses = 0,
    int expiresInHours = 0,
    String name = '',
    bool approveNewMembers = false,
  }) async {
    final res = await _dio.post('/v1/channels/$id/invites', data: {
      'max_uses': maxUses,
      'expires_in_hours': expiresInHours,
      'name': name,
      'approve_new_members': approveNewMembers,
    });
    return res.data['url'] as String;
  }

  /// Lists a channel's invite links. Same permission as minting one — a link to
  /// a private channel is the key to it, so subscribers get a 403.
  Future<List<ChannelInvite>> listChannelInvites(String id) async {
    final res = await _dio.get('/v1/channels/$id/invites');
    final list = (res.data is Map ? res.data['invites'] : null);
    if (list is! List) return const [];
    return list.whereType<Map>().map((e) => ChannelInvite.fromJson(e.cast<String, dynamic>())).toList();
  }

  /// Deletes ONE invite link and mints nothing. Use this wherever several links
  /// are managed — [revokeChannelInvite] ROTATES, replacing a limited link with
  /// an unlimited, never-expiring one, which would quietly widen access.
  Future<void> deleteChannelInvite(String id, String token) =>
      _dio.delete('/v1/channels/$id/invites/$token');

  /// Revokes the channel's link and returns a freshly minted replacement.
  /// Rotation, for the setup screen's single permanent link.
  Future<String> revokeChannelInvite(String id, String token) async {
    final res = await _dio.post('/v1/channels/$id/invites/revoke', data: {'token': token});
    return res.data['url'] as String;
  }

  /// Joins a channel via an invite token.
  ///
  /// Returns [ChannelJoinResult.joined] with the channel, or
  /// [ChannelJoinResult.requested] when the channel is approval-gated and the
  /// join is now pending admin approval — the server answers that with HTTP 202
  /// and a body of `{"status":"requested"}` (which has no channel `id`).
  Future<ChannelJoinResult> joinChannelByToken(String token) async {
    final res = await _dio.post('/v1/channels/join', data: {'token': token});
    final data = res.data;
    if (res.statusCode == 202 || (data is Map && data['status'] == 'requested')) {
      return const ChannelJoinResult.requested();
    }
    return ChannelJoinResult.joined(Channel.fromJson(data as Map<String, dynamic>));
  }

  /// Pin or unpin a channel in the caller's own list.
  Future<void> pinChannel(String id, bool pinned) => pinned
      ? _dio.post('/v1/channels/$id/pin')
      : _dio.delete('/v1/channels/$id/pin');

  Future<void> pinChannelPost(String channelId, String postId, bool pinned) => pinned
      ? _dio.post('/v1/channels/$channelId/posts/$postId/pin')
      : _dio.delete('/v1/channels/$channelId/posts/$postId/pin');

  /// Deletes a channel post (owner/admins only).
  Future<void> deleteChannelPost(String channelId, String postId) =>
      _dio.delete('/v1/channels/$channelId/posts/$postId');

  /// Edits a channel post's text (owner/admins, within 15 min of posting).
  /// Throws (403 edit_window) if the edit window has closed.
  Future<void> editChannelPost(String channelId, String postId, String body) =>
      _dio.patch('/v1/channels/$channelId/posts/$postId', data: {'body': body});

  Future<int> shareChannelPost(String channelId, String postId) async {
    final res = await _dio.post('/v1/channels/$channelId/posts/$postId/share');
    return (res.data['shares'] as num?)?.toInt() ?? 0;
  }

  Future<List<ChannelPost>> searchChannelPosts(String channelId, String q) async {
    final res = await _dio.get('/v1/channels/$channelId/posts/search', queryParameters: {'q': q});
    return ((res.data['posts'] as List?) ?? [])
        .map((e) => ChannelPost.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  Future<void> setChannelMemberRole(String channelId, String userId, String role) =>
      _dio.post('/v1/channels/$channelId/members/$userId/role', data: {'role': role});

  /// Lists a channel's members with their roles (Administrators screen).
  Future<List<ChannelMember>> listChannelMembers(String id) async {
    final res = await _dio.get('/v1/channels/$id/members');
    final list = (res.data['members'] as List?) ?? const [];
    return list.map((e) => ChannelMember.fromJson((e as Map).cast<String, dynamic>())).toList();
  }

  /// One shared-content bucket for the channel profile tabs:
  /// media | files | audio | links | polls. Items are raw maps — attachments
  /// carry an `attachment` object, links a `body`, polls a full post.
  Future<List<Map<String, dynamic>>> channelShared(String id, String type) async {
    final res = await _dio.get('/v1/channels/$id/shared', queryParameters: {'type': type});
    final list = (res.data['items'] as List?) ?? const [];
    return list.map((e) => (e as Map).cast<String, dynamic>()).toList();
  }

  /// Same buckets for a conversation (group profile tabs) — members only.
  Future<List<Map<String, dynamic>>> conversationShared(String convId, String type) async {
    final res = await _dio.get('/v1/conversations/$convId/shared', queryParameters: {'type': type});
    final list = (res.data['items'] as List?) ?? const [];
    return list.map((e) => (e as Map).cast<String, dynamic>()).toList();
  }

  // ── F3 channel settings: moderation + permissions ───────────────────────────

  /// Toggles a channel's join-approval / comments switches (admin).
  Future<Channel> updateChannelSettings(String id, {bool? joinApproval, bool? commentsEnabled, bool? restrictSharing}) async {
    final res = await _dio.patch('/v1/channels/$id/settings', data: {
      if (joinApproval != null) 'join_approval': joinApproval,
      if (commentsEnabled != null) 'comments_enabled': commentsEnabled,
      if (restrictSharing != null) 'restrict_sharing': restrictSharing,
    });
    return Channel.fromJson(res.data as Map<String, dynamic>);
  }

  /// Unified search: {users, messages, channel_posts, public_channels}.
  Future<Map<String, dynamic>> globalSearch(String q) async {
    final res = await _dio.get('/v1/search/global', queryParameters: {'q': q});
    return (res.data as Map).cast<String, dynamic>();
  }

  /// Media/Files/Music/Voice/Links search tabs: {items}. type = media|files|audio|links.
  Future<Map<String, dynamic>> searchMedia(String type, String q) async {
    final res = await _dio.get('/v1/search/media', queryParameters: {'type': type, if (q.isNotEmpty) 'q': q});
    return (res.data as Map).cast<String, dynamic>();
  }

  /// Sets an admin's granular permission flags (owner only).
  Future<void> setChannelAdminPerms(String channelId, String userId, ChannelPerms perms) =>
      _dio.post('/v1/channels/$channelId/members/$userId/perms', data: perms.toJson());

  /// Hands channel ownership to an existing member (owner only).
  Future<void> transferChannelOwnership(String channelId, String userId) =>
      _dio.post('/v1/channels/$channelId/transfer', data: {'user_id': userId});

  Future<void> banChannelMember(String channelId, String userId) =>
      _dio.post('/v1/channels/$channelId/members/$userId/ban');
  Future<void> removeChannelMember(String channelId, String userId) =>
      _dio.delete('/v1/channels/$channelId/members/$userId');
  Future<void> unbanChannelMember(String channelId, String userId) =>
      _dio.delete('/v1/channels/$channelId/members/$userId/ban');

  Future<List<ChannelPersonRef>> listChannelBans(String id) async {
    final res = await _dio.get('/v1/channels/$id/bans');
    final list = (res.data['banned'] as List?) ?? const [];
    return list.map((e) => ChannelPersonRef.fromJson((e as Map).cast<String, dynamic>())).toList();
  }

  Future<List<ChannelPersonRef>> listJoinRequests(String id) async {
    final res = await _dio.get('/v1/channels/$id/requests');
    final list = (res.data['requests'] as List?) ?? const [];
    return list.map((e) => ChannelPersonRef.fromJson((e as Map).cast<String, dynamic>())).toList();
  }

  Future<void> approveJoinRequest(String channelId, String userId) =>
      _dio.post('/v1/channels/$channelId/requests/$userId/approve');
  Future<void> rejectJoinRequest(String channelId, String userId) =>
      _dio.post('/v1/channels/$channelId/requests/$userId/reject');

  Future<void> reportChannel(String channelId, {required String reason, String details = ''}) =>
      _dio.post('/v1/channels/$channelId/report', data: {'reason': reason, 'details': details});

  // ── Photos (channel avatar/banner, group avatar) ────────────────────────────
  /// Public image URLs (no auth header needed — served publicly).
  String channelAvatarUrl(String id) => '${Env.apiBaseUrl}/v1/channels/$id/avatar';
  String channelBannerUrl(String id) => '${Env.apiBaseUrl}/v1/channels/$id/banner';
  String groupAvatarUrl(String id) => '${Env.apiBaseUrl}/v1/conversations/$id/avatar';

  /// A user's uploaded avatar (public). Use only when the user is known to have
  /// one (else it 404s and the caller's initial-fallback shows). For users that
  /// carry an `avatar_url` field, prefer that directly.
  String userAvatarUrl(String id) => '${Env.apiBaseUrl}/v1/users/$id/avatar';

  // ── Stories (ephemeral 24h photo/video) ─────────────────────────────────────
  // ── Stickers (personal pack) ─────────────────────────────────────────────
  /// The caller's stickers.
  Future<List<StickerItem>> listStickers() async {
    final res = await _dio.get('/v1/stickers');
    final list = res.data is Map ? res.data['stickers'] : null;
    if (list is! List) return const [];
    return list.whereType<Map>().map((e) => StickerItem.fromJson(e.cast<String, dynamic>())).toList();
  }

  /// Marks an already-uploaded, owned image as a sticker. Ownership is what
  /// makes it sendable, so there is no second upload.
  Future<StickerItem> addSticker(String fileId, {String emoji = ''}) async {
    final res = await _dio.post('/v1/stickers', data: {'file_id': fileId, 'emoji': emoji});
    return StickerItem.fromJson((res.data as Map).cast<String, dynamic>());
  }

  Future<void> deleteSticker(String id) => _dio.delete('/v1/stickers/$id');

  /// The sticker catalogue. Empty [q] is "trending"; a query filters by title —
  /// one endpoint, because they are one query with a different WHERE.
  Future<List<StickerPack>> listStickerPacks({String q = ''}) async {
    final res = await _dio.get('/v1/sticker-packs', queryParameters: q.isEmpty ? null : {'q': q});
    final list = res.data is Map ? res.data['packs'] : null;
    if (list is! List) return const [];
    return list.whereType<Map>().map((e) => StickerPack.fromJson(e.cast<String, dynamic>())).toList();
  }

  /// Stickers the caller has through installed packs, grouped by pack.
  Future<List<InstalledStickerPack>> listInstalledStickerPacks() async {
    final res = await _dio.get('/v1/sticker-packs/installed');
    final list = res.data is Map ? res.data['packs'] : null;
    if (list is! List) return const [];
    return list.whereType<Map>().map((e) => InstalledStickerPack.fromJson(e.cast<String, dynamic>())).toList();
  }

  /// Bytes for a sticker that belongs to a pack.
  ///
  /// Not the vault's content URL: that resolves files by owner, and pack
  /// stickers belong to the system account, so it 404s for everyone.
  String packStickerUrl(String fileId) => '${Env.apiBaseUrl}/v1/sticker-packs/sticker/$fileId';

  Future<void> installStickerPack(String id) => _dio.post('/v1/sticker-packs/$id/install');

  Future<void> uninstallStickerPack(String id) => _dio.delete('/v1/sticker-packs/$id/install');

  /// Active stories from my contacts + my own, grouped by author.
  Future<List<StoryGroup>> listStories() async {
    final res = await _dio.get('/v1/stories');
    final data = res.data is Map ? (res.data as Map)['stories'] : null;
    final list = (data as List?) ?? const [];
    // Parse defensively: a single malformed group must not blank the whole bar.
    final out = <StoryGroup>[];
    for (final e in list) {
      try {
        out.add(StoryGroup.fromJson((e as Map).cast<String, dynamic>()));
      } catch (_) {/* skip bad group */}
    }
    return out;
  }

  /// Posts a story from an owned file (photo/video).
  ///
  /// [audience] is 'contacts' (default) or 'public' for a personal story;
  /// 'members' or 'public' for a channel story; always 'members' for a group.
  /// Pass at most one of [channelId]/[conversationId] — a story lives on one
  /// surface, and the server rejects both.
  Future<void> createStory(
    String fileId, {
    String caption = '',
    String audience = 'contacts',
    String? channelId,
    String? conversationId,
  }) =>
      _dio.post('/v1/stories', data: {
        'file_id': fileId,
        'caption': caption,
        'audience': audience,
        if (channelId != null) 'channel_id': channelId,
        if (conversationId != null) 'conversation_id': conversationId,
      });

  /// Membership-scoped story media URL (needs authHeaders unless resolved).
  String storyMediaUrl(String storyId) => '${Env.apiBaseUrl}/v1/stories/$storyId/media';

  Future<void> viewStory(String storyId) => _dio.post('/v1/stories/$storyId/view');

  Future<void> deleteStory(String storyId) => _dio.delete('/v1/stories/$storyId');

  /// Who viewed my story (author only): {count, viewers:[{id, display_name, has_avatar}]}.
  Future<Map<String, dynamic>> storyViewers(String storyId) async {
    final res = await _dio.get('/v1/stories/$storyId/viewers');
    return (res.data as Map).cast<String, dynamic>();
  }

  Future<Channel> uploadChannelAvatar(String id, File file) async {
    final form = FormData.fromMap({'file': await MultipartFile.fromFile(file.path, filename: file.path.split('/').last)});
    final res = await _dio.post('/v1/channels/$id/avatar', data: form);
    return Channel.fromJson(res.data as Map<String, dynamic>);
  }

  Future<Channel> uploadChannelBanner(String id, File file) async {
    final form = FormData.fromMap({'file': await MultipartFile.fromFile(file.path, filename: file.path.split('/').last)});
    final res = await _dio.post('/v1/channels/$id/banner', data: form);
    return Channel.fromJson(res.data as Map<String, dynamic>);
  }

  Future<void> uploadGroupAvatar(String id, File file) async {
    final form = FormData.fromMap({'file': await MultipartFile.fromFile(file.path, filename: file.path.split('/').last)});
    await _dio.post('/v1/conversations/$id/avatar', data: form);
  }

  // ── Channel post comments ───────────────────────────────────────────────────
  Future<List<PostComment>> listPostComments(String channelId, String postId) async {
    final res = await _dio.get('/v1/channels/$channelId/posts/$postId/comments');
    return ((res.data['comments'] as List?) ?? [])
        .map((e) => PostComment.fromJson((e as Map).cast<String, dynamic>()))
        .toList();
  }

  Future<void> createPostComment(String channelId, String postId, String body) =>
      _dio.post('/v1/channels/$channelId/posts/$postId/comments', data: {'body': body});

  Future<void> deletePostComment(String channelId, String postId, String commentId) =>
      _dio.delete('/v1/channels/$channelId/posts/$postId/comments/$commentId');

  // ── Scheduled channel posts ─────────────────────────────────────────────────
  /// RFC3339 (no fractional seconds) — matches the backend's time.RFC3339 parse.
  static String _rfc3339(DateTime t) {
    final u = t.toUtc();
    String two(int n) => n.toString().padLeft(2, '0');
    return '${u.year}-${two(u.month)}-${two(u.day)}T${two(u.hour)}:${two(u.minute)}:${two(u.second)}Z';
  }

  Future<void> schedulePost(String channelId, String body, DateTime at) =>
      _dio.post('/v1/channels/$channelId/posts/schedule', data: {'body': body, 'scheduled_at': _rfc3339(at)});

  Future<List<ScheduledPost>> listScheduledPosts(String channelId) async {
    final res = await _dio.get('/v1/channels/$channelId/posts/scheduled');
    return ((res.data['scheduled'] as List?) ?? [])
        .map((e) => ScheduledPost.fromJson((e as Map).cast<String, dynamic>()))
        .toList();
  }

  Future<void> cancelScheduledPost(String channelId, String schedId) =>
      _dio.delete('/v1/channels/$channelId/posts/scheduled/$schedId');

  // ── Marketplace + ByteCoin wallet ─────────────────────────────────────────

  /// My store, or null when I haven't created one (the 404 is expected state,
  /// not an error).
  Future<MyStore?> myStore() async {
    try {
      final res = await _dio.get('/v1/market/me/store');
      return MyStore.fromJson(res.data as Map<String, dynamic>);
    } on DioException catch (e) {
      if (e.response?.statusCode == 404) return null;
      rethrow;
    }
  }

  Future<Store> createStore({required String name, String description = ''}) async {
    final res = await _dio.post('/v1/market/me/store',
        data: {'name': name, 'description': description});
    return Store.fromJson(res.data['store'] as Map<String, dynamic>);
  }

  Future<Store> updateStore({required String name, String description = ''}) async {
    final res = await _dio.patch('/v1/market/me/store',
        data: {'name': name, 'description': description});
    return Store.fromJson(res.data['store'] as Map<String, dynamic>);
  }

  Future<Store> uploadStoreAvatar(File file) async {
    final form = FormData.fromMap({'file': await MultipartFile.fromFile(file.path, filename: file.path.split('/').last)});
    final res = await _dio.post('/v1/market/me/store/avatar', data: form);
    return Store.fromJson(res.data['store'] as Map<String, dynamic>);
  }

  Future<Store> uploadStoreCover(File file) async {
    final form = FormData.fromMap({'file': await MultipartFile.fromFile(file.path, filename: file.path.split('/').last)});
    final res = await _dio.post('/v1/market/me/store/cover', data: form);
    return Store.fromJson(res.data['store'] as Map<String, dynamic>);
  }

  /// Lists exactly one of [fileId] / [folderId] at [priceCoins].
  Future<StoreItemView> createStoreItem({
    String? fileId,
    String? folderId,
    required String title,
    String description = '',
    required int priceCoins,
  }) async {
    final res = await _dio.post('/v1/market/me/store/items', data: {
      if (fileId != null) 'file_id': fileId,
      if (folderId != null) 'folder_id': folderId,
      'title': title,
      'description': description,
      'price_coins': priceCoins,
    });
    return StoreItemView.fromJson(res.data['item'] as Map<String, dynamic>);
  }

  Future<StoreItemView> updateStoreItem(
    String id, {
    required String title,
    String description = '',
    required int priceCoins,
    bool active = true,
  }) async {
    final res = await _dio.patch('/v1/market/items/$id', data: {
      'title': title,
      'description': description,
      'price_coins': priceCoins,
      'active': active,
    });
    return StoreItemView.fromJson(res.data['item'] as Map<String, dynamic>);
  }

  Future<void> deleteStoreItem(String id) => _dio.delete('/v1/market/items/$id');

  /// Public storefront by token (works signed out on the web too).
  Future<MarketStoreView> getMarketStore(String token) async {
    final res = await _dio.get('/v1/market/stores/$token');
    return MarketStoreView.fromJson(res.data as Map<String, dynamic>);
  }

  /// Records the store in my "unlocked" list so it reappears in the Market tab.
  Future<void> unlockStore(String token) => _dio.post('/v1/market/stores/$token/unlock');

  Future<List<UnlockedStore>> listUnlockedStores() async {
    final res = await _dio.get('/v1/market/unlocked');
    return ((res.data['stores'] as List?) ?? [])
        .map((e) => UnlockedStore.fromJson((e as Map).cast<String, dynamic>()))
        .toList();
  }

  Future<List<MarketOrderItem>> myPurchases() async {
    final res = await _dio.get('/v1/market/purchases');
    return ((res.data['orders'] as List?) ?? [])
        .map((e) => MarketOrderItem.fromJson((e as Map).cast<String, dynamic>()))
        .toList();
  }

  Future<List<StoreSale>> storeSales() async {
    final res = await _dio.get('/v1/market/me/store/orders');
    return ((res.data['orders'] as List?) ?? [])
        .map((e) => StoreSale.fromJson((e as Map).cast<String, dynamic>()))
        .toList();
  }

  /// The money moment. Server-atomic: debit, 70/30 split, delivery — or nothing.
  ///
  /// [expectedPriceCoins] is the price the buyer SAW; the server refuses with
  /// 409 price_changed if the seller repriced in between. The receive timeout
  /// is stretched: a folder purchase may clone thousands of files in one
  /// transaction, and a false timeout on a completed purchase reads as "failed"
  /// after money moved.
  Future<PurchaseReceipt> buyStoreItem(String itemId, {required int expectedPriceCoins}) async {
    final res = await _dio.post(
      '/v1/market/items/$itemId/buy',
      data: {'expected_price_coins': expectedPriceCoins},
      options: Options(receiveTimeout: const Duration(minutes: 3)),
    );
    return PurchaseReceipt.fromJson(res.data as Map<String, dynamic>);
  }

  Future<Wallet> getWallet() async {
    final res = await _dio.get('/v1/wallet');
    return Wallet.fromJson(res.data as Map<String, dynamic>);
  }

  /// Watch & Earn + Refer & Earn state. Coins are credited only by the AdMob
  /// SSV callback, so this is a read — there is no "claim" endpoint by design.
  Future<EarnStatus> earnStatus() async {
    final res = await _dio.get('/v1/earn/status');
    return EarnStatus.fromJson(res.data as Map<String, dynamic>);
  }

  Future<List<CoinLedgerEntry>> walletLedger({int? before, int limit = 50}) async {
    final res = await _dio.get('/v1/wallet/ledger', queryParameters: {
      if (before != null) 'before': before,
      'limit': limit,
    });
    return ((res.data['entries'] as List?) ?? [])
        .map((e) => CoinLedgerEntry.fromJson((e as Map).cast<String, dynamic>()))
        .toList();
  }

  Future<List<CoinPack>> coinPacks() async {
    final res = await _dio.get('/v1/wallet/packs');
    return ((res.data['packs'] as List?) ?? [])
        .map((e) => CoinPack.fromJson((e as Map).cast<String, dynamic>()))
        .toList();
  }

  Future<Withdrawal> createWithdrawal({
    required int amountCoins,
    required String cryptoAddress,
    required String cryptoNetwork,
  }) async {
    final res = await _dio.post('/v1/wallet/withdrawals', data: {
      'amount_coins': amountCoins,
      'crypto_address': cryptoAddress,
      'crypto_network': cryptoNetwork,
    });
    return Withdrawal.fromJson(res.data as Map<String, dynamic>);
  }

  Future<List<Withdrawal>> listWithdrawals() async {
    final res = await _dio.get('/v1/wallet/withdrawals');
    return ((res.data['withdrawals'] as List?) ?? [])
        .map((e) => Withdrawal.fromJson((e as Map).cast<String, dynamic>()))
        .toList();
  }

  // Public image URLs (no auth needed — the token is the gate).
  String storeAvatarUrl(String token) => '${Env.apiBaseUrl}/v1/market/stores/$token/avatar';
  String storeCoverUrl(String token) => '${Env.apiBaseUrl}/v1/market/stores/$token/cover';
  String storeItemPosterUrl(String token, String itemId) =>
      '${Env.apiBaseUrl}/v1/market/stores/$token/items/$itemId/poster';
}
