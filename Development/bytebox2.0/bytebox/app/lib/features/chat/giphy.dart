import 'package:dio/dio.dart';

import '../../core/env.dart';

/// One GIF from GIPHY.
class GiphyGif {
  final String id;

  /// Small looping preview for the grid. Downscaled by GIPHY, so the picker
  /// does not pull full-size art for a wall of thumbnails.
  final String previewUrl;

  /// Full-size GIF, fetched only once something is actually chosen.
  final String fullUrl;
  final String title;
  final double aspect;

  const GiphyGif({
    required this.id,
    required this.previewUrl,
    required this.fullUrl,
    this.title = '',
    this.aspect = 1,
  });

  factory GiphyGif.fromJson(Map<String, dynamic> j) {
    final images = (j['images'] as Map?)?.cast<String, dynamic>() ?? const {};
    Map<String, dynamic> img(String k) => (images[k] as Map?)?.cast<String, dynamic>() ?? const {};
    final small = img('fixed_width_downsampled');
    final full = img('downsized_medium');
    final w = double.tryParse('${small['width']}') ?? 1;
    final h = double.tryParse('${small['height']}') ?? 1;
    return GiphyGif(
      id: (j['id'] as String?) ?? '',
      previewUrl: (small['url'] as String?) ?? (full['url'] as String?) ?? '',
      // Falls back to the preview rather than an empty string: a GIF that
      // cannot be sent at full size is still better sent small than not at all.
      fullUrl: (full['url'] as String?) ?? (small['url'] as String?) ?? '',
      title: (j['title'] as String?) ?? '',
      aspect: h == 0 ? 1 : w / h,
    );
  }
}

/// Thrown when the build carries no GIPHY key, so callers can say so instead of
/// showing an empty grid.
class GiphyNotConfigured implements Exception {
  @override
  String toString() => 'No GIPHY API key in this build';
}

/// Minimal GIPHY client: trending, and search.
///
/// Hand-rolled rather than pulled from a package because every Flutter GIPHY
/// package ships its own full-screen picker, and this one has to live as a tab
/// inside a sheet that already exists. The REST surface being wrapped is two
/// endpoints.
///
/// Note the Tenor alternative is not an option: Google is shutting that API
/// down and its Flutter package stopped being maintained in June 2026.
class Giphy {
  final Dio _dio;
  Giphy([Dio? dio])
      : _dio = dio ??
            Dio(BaseOptions(
              baseUrl: 'https://api.giphy.com/v1/gifs',
              connectTimeout: const Duration(seconds: 12),
              receiveTimeout: const Duration(seconds: 20),
            ));

  /// GIFs for [query], or what is trending when it is empty.
  ///
  /// `rating: 'pg-13'` is deliberate. GIPHY's default returns everything, and a
  /// sticker drawer in a messaging app is not the place to surprise anyone.
  Future<List<GiphyGif>> search(String query, {int limit = 30, int offset = 0}) async {
    if (!Env.giphyEnabled) throw GiphyNotConfigured();
    final trending = query.trim().isEmpty;
    final res = await _dio.get(
      trending ? '/trending' : '/search',
      queryParameters: {
        'api_key': Env.giphyApiKey,
        'limit': limit,
        'offset': offset,
        'rating': 'pg-13',
        'bundle': 'messaging_non_clips',
        if (!trending) 'q': query.trim(),
      },
    );
    final data = res.data is Map ? (res.data as Map)['data'] : null;
    if (data is! List) return const [];
    return data
        .whereType<Map>()
        .map((e) => GiphyGif.fromJson(e.cast<String, dynamic>()))
        .where((g) => g.previewUrl.isNotEmpty)
        .toList();
  }
}
