import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:lottie/lottie.dart';

import '../../core/models.dart';

/// One sticker, drawn in whatever format it happens to be.
///
/// Stickers arrive as either a picture or Lottie JSON, and the two need
/// completely different widgets — JSON given to an image widget renders as
/// nothing, silently. Every surface that draws a sticker goes through here so
/// that decision is made once instead of three times, each free to be wrong.
class StickerImage extends StatelessWidget {
  final StickerItem sticker;

  /// Authed URL for the sticker's bytes.
  final String url;
  final Map<String, String> headers;
  final double? width;
  final double? height;

  /// Animated stickers loop in the picker but should not compete with the
  /// conversation once sent — Telegram plays a sent sticker once and stops.
  final bool loop;

  const StickerImage({
    super.key,
    required this.sticker,
    required this.url,
    required this.headers,
    this.width,
    this.height,
    this.loop = true,
  });

  @override
  Widget build(BuildContext context) {
    final blank = SizedBox(width: width, height: height);
    if (sticker.isLottie) {
      return Lottie.network(
        url,
        headers: headers,
        width: width,
        height: height,
        repeat: loop,
        fit: BoxFit.contain,
        frameBuilder: (_, child, composition) => composition == null ? blank : child,
        errorBuilder: (_, _, _) => Icon(Icons.broken_image_outlined, size: (width ?? 32) * 0.5, color: Colors.black26),
      );
    }
    return CachedNetworkImage(
      imageUrl: url,
      httpHeaders: headers,
      width: width,
      height: height,
      fit: BoxFit.contain,
      placeholder: (_, _) => blank,
      errorWidget: (_, _, _) => Icon(Icons.broken_image_outlined, size: (width ?? 32) * 0.5, color: Colors.black26),
    );
  }
}
