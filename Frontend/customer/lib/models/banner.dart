import 'package:flutter/material.dart';

/// The Home screen's top banner/slider -- fully admin-managed (image, text
/// and color come from the backend, not hardcoded). Admin banners come first,
/// then sponsored ones: a seller paid to promote one of their products.
class AppBanner {
  AppBanner({
    this.id,
    required this.title,
    this.subtitle,
    this.imageUrl,
    this.videoUrl,
    this.backgroundColor,
    required this.buttonText,
    this.displaySeconds = 4,
    this.productId,
    this.sponsored = false,
    this.sellerName,
  });

  final String? id;
  final String title;
  final String? subtitle;
  final String? imageUrl;

  /// A short clip the admin uploaded; plays muted in place of the image.
  /// The image, when both are set, shows until it is ready.
  final String? videoUrl;
  final Color? backgroundColor;
  final String buttonText;

  /// How long this slide stays on screen before the slider moves on.
  final int displaySeconds;

  /// The promoted product; a tap on a sponsored banner opens it.
  final String? productId;
  final bool sponsored;
  final String? sellerName;

  factory AppBanner.fromJson(Map<String, dynamic> json) => AppBanner(
    id: json['id']?.toString(),
    title: (json['title'] as String?) ?? '',
    subtitle: _str(json['subtitle']),
    imageUrl: _str(json['imageUrl']),
    videoUrl: _str(json['videoUrl']),
    backgroundColor: _parseHex(json['backgroundColor'] as String?),
    buttonText: _str(json['buttonText']) ?? 'Shop Now',
    displaySeconds: _seconds(json['displaySeconds']),
    productId: _str(json['productId']),
    sponsored: json['sponsored'] == true,
    sellerName: _str(json['sellerName']),
  );

  /// A blank string counts as unset.
  static String? _str(Object? v) {
    if (v is! String) return null;
    return v.trim().isEmpty ? null : v;
  }

  static int _seconds(Object? v) {
    final n = v is num ? v.round() : int.tryParse('${v ?? ''}');
    if (n == null || n <= 0) return 4;
    return n.clamp(1, 30);
  }

  static Color? _parseHex(String? hex) {
    if (hex == null || !RegExp(r'^#[0-9A-Fa-f]{6}$').hasMatch(hex)) return null;
    return Color(int.parse('FF${hex.substring(1)}', radix: 16));
  }
}
