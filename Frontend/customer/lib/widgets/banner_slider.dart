import 'dart:async';

import 'package:flutter/material.dart';
import 'package:video_player/video_player.dart';
import '../core/app_colors.dart';
import '../models/banner.dart';
import 'app_network_image.dart';
import '../l10n/tr.dart';
import '../screens/products/product_details_screen.dart';

/// The Home screen's top banner -- swipeable when the admin has configured
/// more than one (GET /banners). Falls back to a default look if the admin
/// hasn't set anything up yet, so Home never looks broken.
///
/// Each slide stays up for its own [AppBanner.displaySeconds], then the
/// slider moves to the next one (a one-shot timer restarted on every page
/// change, held while the shopper is dragging).
class BannerSlider extends StatefulWidget {
  const BannerSlider({super.key, required this.banners, required this.onShopNow});

  final List<AppBanner> banners;
  final VoidCallback onShopNow;

  @override
  State<BannerSlider> createState() => _BannerSliderState();
}

class _BannerSliderState extends State<BannerSlider> {
  final _controller = PageController();
  int _page = 0;
  // Matches whichever banner is currently shown, so the box is always
  // exactly that image's own shape -- no cropping, no leftover background
  // showing at the sides. Reasonable default while a size hasn't loaded yet.
  double _aspectRatio = 2.3;
  Timer? _advance;
  bool _dragging = false;

  AppBanner get _fallback => AppBanner(title: context.tr('w.banner_fallback_title'), backgroundColor: AppColors.navy, buttonText: context.tr('w.banner_fallback_button'));

  List<AppBanner> get _banners => widget.banners.isEmpty ? [_fallback] : widget.banners;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      _measure(_banners.first);
      _schedule();
    });
  }

  @override
  void didUpdateWidget(BannerSlider oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.banners == widget.banners) return;
    if (_page >= _banners.length) {
      _page = 0;
      if (_controller.hasClients) _controller.jumpToPage(0);
    }
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      _measure(_banners[_page.clamp(0, _banners.length - 1)]);
      _schedule();
    });
  }

  @override
  void dispose() {
    _advance?.cancel();
    _controller.dispose();
    super.dispose();
  }

  /// Starts the countdown for the slide on screen. A video slide gets the
  /// same countdown: a clip still running when it ends is simply left.
  void _schedule() {
    _advance?.cancel();
    _advance = null;
    final banners = _banners;
    if (!mounted || _dragging || banners.length < 2) return;
    final banner = banners[_page.clamp(0, banners.length - 1)];
    _advance = Timer(Duration(seconds: banner.displaySeconds.clamp(1, 30)), _next);
  }

  void _next() {
    if (!mounted || _dragging || !_controller.hasClients) return;
    final next = (_page + 1) % _banners.length;
    _controller.animateToPage(next, duration: const Duration(milliseconds: 450), curve: Curves.easeInOut);
  }

  bool _onScroll(ScrollNotification n) {
    if (n.depth != 0) return false;
    if (n is ScrollStartNotification && n.dragDetails != null) {
      _dragging = true;
      _advance?.cancel();
    } else if (n is ScrollEndNotification && _dragging) {
      _dragging = false;
      _schedule();
    }
    return false;
  }

  void _openProduct(String productId) {
    Navigator.of(context).push(MaterialPageRoute(builder: (_) => ProductDetailsScreen(productId: productId)));
  }

  void _measure(AppBanner banner) {
    // A clip reports its own shape once it has loaded (see _BannerVideo).
    if (banner.videoUrl != null) return;
    if (banner.imageUrl == null) {
      if (mounted) setState(() => _aspectRatio = 2.6);
      return;
    }
    final stream = appImageProvider(banner.imageUrl!).resolve(const ImageConfiguration());
    late ImageStreamListener listener;
    listener = ImageStreamListener((info, _) {
      stream.removeListener(listener);
      try {
        final ratio = info.image.width / info.image.height;
        if (mounted) setState(() => _aspectRatio = ratio.clamp(1.4, 3.2));
      } catch (_) {
        // The web <img> fallback exposes no pixel data (info.image throws
        // UnsupportedError), so the default ratio stays.
      }
    }, onError: (error, stack) => stream.removeListener(listener));
    stream.addListener(listener);
  }

  @override
  Widget build(BuildContext context) {
    final banners = _banners;
    return Column(
      children: [
        AspectRatio(
          aspectRatio: _aspectRatio,
          child: NotificationListener<ScrollNotification>(
            onNotification: _onScroll,
            child: PageView.builder(
              controller: _controller,
              itemCount: banners.length,
              onPageChanged: (i) {
                setState(() => _page = i);
                _measure(banners[i]);
                _schedule();
              },
              itemBuilder: (context, i) => Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16),
                child: _BannerCard(
                  banner: banners[i],
                  // A sponsored banner opens the product it promotes; admin
                  // banners keep the plain "Shop Now" behaviour.
                  onShopNow: banners[i].sponsored && banners[i].productId != null ? () => _openProduct(banners[i].productId!) : widget.onShopNow,
                  onTap: banners[i].sponsored && banners[i].productId != null ? () => _openProduct(banners[i].productId!) : null,
                  // Only the banner on screen plays; the neighbours PageView
                  // builds ahead stay paused.
                  playing: i == _page,
                  onRatio: (ratio) {
                    if (mounted && i == _page) setState(() => _aspectRatio = ratio.clamp(1.4, 3.2));
                  },
                ),
              ),
            ),
          ),
        ),
        if (banners.length > 1) ...[
          const SizedBox(height: 8),
          Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: List.generate(
              banners.length,
              (i) => AnimatedContainer(
                duration: const Duration(milliseconds: 200),
                margin: const EdgeInsets.symmetric(horizontal: 3),
                width: i == _page ? 18 : 6,
                height: 6,
                decoration: BoxDecoration(color: i == _page ? AppColors.orange : AppColors.border, borderRadius: BorderRadius.circular(4)),
              ),
            ),
          ),
        ],
      ],
    );
  }
}

class _BannerCard extends StatelessWidget {
  const _BannerCard({required this.banner, required this.onShopNow, this.onTap, this.playing = true, this.onRatio});
  final AppBanner banner;
  final VoidCallback onShopNow;

  /// Set only for sponsored banners: the whole card opens the product.
  final VoidCallback? onTap;
  final bool playing;
  final ValueChanged<double>? onRatio;

  @override
  Widget build(BuildContext context) {
    final card = ClipRRect(
      borderRadius: BorderRadius.circular(16),
      child: Container(
        // No padding here -- it must not inset the image layer below, or a
        // band of the plain background color shows around the edges instead
        // of the photo filling the whole card.
        decoration: BoxDecoration(color: banner.backgroundColor ?? AppColors.navy),
        child: Stack(
          fit: StackFit.expand,
          children: [
            // The surrounding box is already sized to this image's exact
            // aspect ratio (see _BannerSliderState._measure), so cover fills
            // it edge to edge without cropping or leaving gaps.
            if (banner.videoUrl != null)
              _BannerVideo(url: banner.videoUrl!, poster: banner.imageUrl, playing: playing, onRatio: onRatio)
            else if (banner.imageUrl != null)
              AppNetworkImage(banner.imageUrl!, fit: BoxFit.cover, error: const SizedBox.shrink()),
            // A scrim so the title/button stay readable over any photo.
            if (banner.imageUrl != null || banner.videoUrl != null) Container(color: Colors.black.withValues(alpha: 0.32)),
            Padding(
              padding: const EdgeInsets.all(18),
              child: Row(
                children: [
                  Expanded(
                    // A wide image can leave the card under 100px tall, so the
                    // text block scales down instead of overflowing.
                    child: LayoutBuilder(
                      builder: (context, c) => FittedBox(
                        fit: BoxFit.scaleDown,
                        alignment: Alignment.centerLeft,
                        child: SizedBox(
                          width: c.maxWidth,
                          child: Column(
                            mainAxisSize: MainAxisSize.min,
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                banner.title,
                                maxLines: 2,
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(color: Colors.white, fontSize: 18, fontWeight: FontWeight.w700, height: 1.25),
                              ),
                              if (banner.subtitle != null) ...[
                                const SizedBox(height: 4),
                                Text(
                                  banner.subtitle!,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: const TextStyle(color: Colors.white70, fontSize: 12),
                                ),
                              ],
                              const SizedBox(height: 12),
                              ElevatedButton(
                                onPressed: onShopNow,
                                style: ElevatedButton.styleFrom(
                                  backgroundColor: AppColors.orange,
                                  foregroundColor: Colors.white,
                                  minimumSize: const Size(110, 36),
                                  tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                                  visualDensity: VisualDensity.compact,
                                  padding: const EdgeInsets.symmetric(horizontal: 16),
                                ),
                                child: Text(banner.buttonText, style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600)),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ),
                  if (banner.imageUrl == null && banner.videoUrl == null) Icon(Icons.shopping_bag_rounded, color: Colors.white.withValues(alpha: 0.85), size: 56),
                ],
              ),
            ),
            if (banner.sponsored)
              Positioned(
                top: 10,
                right: 10,
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                  decoration: BoxDecoration(color: Colors.black.withValues(alpha: 0.55), borderRadius: BorderRadius.circular(20)),
                  child: Text(
                    context.tr('w.banner_sponsored'),
                    style: const TextStyle(color: Colors.white, fontSize: 10.5, fontWeight: FontWeight.w600, letterSpacing: 0.2),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
    final tap = onTap;
    if (tap == null) return card;
    return GestureDetector(onTap: tap, behavior: HitTestBehavior.opaque, child: card);
  }
}

/// The clip behind a banner: muted, played once (no loop), started from the
/// beginning each time its page comes on screen and paused when it leaves. The poster image fills the card until the first
/// frame is ready, and a clip that will not load simply leaves the poster.
class _BannerVideo extends StatefulWidget {
  const _BannerVideo({required this.url, this.poster, required this.playing, this.onRatio});

  final String url;
  final String? poster;
  final bool playing;
  final ValueChanged<double>? onRatio;

  @override
  State<_BannerVideo> createState() => _BannerVideoState();
}

class _BannerVideoState extends State<_BannerVideo> {
  VideoPlayerController? _controller;
  bool _ready = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final controller = VideoPlayerController.networkUrl(Uri.parse(widget.url));
    _controller = controller;
    try {
      await controller.initialize();
      await controller.setLooping(false);
      // Autoplay with sound would be rude, and browsers block it outright.
      await controller.setVolume(0);
      // A newer clip (or dispose) has already taken over and disposed this one.
      if (!mounted || _controller != controller) return;
      setState(() => _ready = true);
      final size = controller.value.size;
      if (size.height > 0) widget.onRatio?.call(size.width / size.height);
      if (widget.playing) await controller.play();
    } catch (_) {
      // A missing or unplayable clip leaves the poster image showing.
      if (mounted) setState(() => _ready = false);
    }
  }

  @override
  void didUpdateWidget(_BannerVideo old) {
    super.didUpdateWidget(old);
    if (old.url != widget.url) {
      _controller?.dispose();
      _controller = null;
      _ready = false;
      _load();
      return;
    }
    final controller = _controller;
    if (!_ready || controller == null) return;
    if (widget.playing == old.playing) return;
    if (widget.playing) {
      controller.seekTo(Duration.zero).then((_) {
        if (mounted && widget.playing && _controller == controller) controller.play();
      });
    } else {
      controller.pause();
    }
  }

  @override
  void dispose() {
    _controller?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final controller = _controller;
    if (!_ready || controller == null) {
      return widget.poster != null ? AppNetworkImage(widget.poster!, fit: BoxFit.cover, error: const SizedBox.shrink()) : const SizedBox.shrink();
    }
    // The card is already sized to the clip's own shape, so cover fills it.
    return FittedBox(
      fit: BoxFit.cover,
      clipBehavior: Clip.hardEdge,
      child: SizedBox(width: controller.value.size.width, height: controller.value.size.height, child: VideoPlayer(controller)),
    );
  }
}
