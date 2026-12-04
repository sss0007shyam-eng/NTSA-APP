import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:image_picker/image_picker.dart';
import '../core/api_client.dart';
import '../core/image_upload.dart';
import '../models/banner.dart';
import '../models/category.dart';
import '../models/coupon.dart';
import '../models/assistant_reply.dart';
import '../models/product.dart';

class ShopProvider extends ChangeNotifier {
  /// Every category, flat: each main category followed by its subcategories.
  List<ShopCategory> categories = [];

  /// The main categories only (the home strip and the Categories tab).
  List<ShopCategory> get topCategories => categories.where((c) => c.isTopLevel).toList();

  /// The subcategories of [parentId] (Men / Women / Kids under Shoes).
  List<ShopCategory> subcategoriesOf(String parentId) => categories.where((c) => c.parentId == parentId).toList();

  ShopCategory? categoryById(String? id) {
    for (final c in categories) {
      if (c.id == id) return c;
    }
    return null;
  }
  List<Product> deals = [];
  List<Product> latest = [];
  List<AppBanner> banners = [];
  List<Coupon> coupons = [];
  bool loading = false;
  String? error;
  String? categoriesError;
  bool categoriesLoaded = false;
  String? couponsError;
  bool couponsLoading = false;
  /// Admin-set delivery slabs: "below X, charge Y". Empty means free delivery.
  List<({int belowPaise, int chargePaise})> deliveryRules = [];

  /// Never throws; the cart just shows free delivery if this fails.
  Future<void> loadDeliveryRules() async {
    try {
      final data = await ApiClient.instance.get('/delivery-rules') as List;
      deliveryRules = data
          .map((e) => (belowPaise: ((e as Map)['belowPaise'] as num).toInt(), chargePaise: (e['chargePaise'] as num).toInt()))
          .toList();
      notifyListeners();
    } catch (_) {
      // Leave whatever was loaded before.
    }
  }

  /// The tightest slab the order falls under (a ₹80 order pays the "below
  /// ₹100" rate); nothing matching means free delivery.
  int deliveryChargeFor(int goodsPaise) {
    final matching = deliveryRules.where((r) => r.belowPaise > goodsPaise).toList()
      ..sort((a, b) => a.belowPaise.compareTo(b.belowPaise));
    return matching.isEmpty ? 0 : matching.first.chargePaise;
  }

  /// Spend this much to get free delivery, or null when it's already free.
  int? freeDeliveryAt() {
    if (deliveryRules.isEmpty) return null;
    final top = deliveryRules.map((r) => r.belowPaise).reduce((a, b) => a > b ? a : b);
    return top;
  }

  Future<void> loadHome() async {
    loading = true;
    error = null;
    notifyListeners();
    try {
      final results = await Future.wait([
        ApiClient.instance.get('/categories'),
        ApiClient.instance.get('/products', query: {'deal': 'true'}),
        ApiClient.instance.get('/products'),
        ApiClient.instance.get('/banners'),
      ]);
      loadDeliveryRules();
      categories = (results[0] as List).map((e) => ShopCategory.fromJson(e as Map<String, dynamic>)).toList();
      categoriesLoaded = true;
      deals = (results[1] as List).map((e) => Product.fromJson(e as Map<String, dynamic>)).toList();
      latest = (results[2] as List).map((e) => Product.fromJson(e as Map<String, dynamic>)).toList();
      banners = (results[3] as List).map((e) => AppBanner.fromJson(e as Map<String, dynamic>)).toList();
    } catch (e) {
      error = e.toString();
    } finally {
      loading = false;
      notifyListeners();
    }
  }

  /// Never throws; failures land in [categoriesError].
  Future<void> loadCategories() async {
    categoriesError = null;
    notifyListeners();
    try {
      categories = (await ApiClient.instance.get('/categories') as List).map((e) => ShopCategory.fromJson(e as Map<String, dynamic>)).toList();
      categoriesLoaded = true;
    } catch (e) {
      categoriesError = e.toString();
    }
    notifyListeners();
  }

  /// Never throws; failures land in [couponsError].
  Future<void> loadCoupons() async {
    couponsLoading = true;
    couponsError = null;
    notifyListeners();
    try {
      coupons = (await ApiClient.instance.get('/coupons') as List).map((e) => Coupon.fromJson(e as Map<String, dynamic>)).toList();
    } catch (e) {
      couponsError = e.toString();
    } finally {
      couponsLoading = false;
      notifyListeners();
    }
  }

  // `minPrice`/`maxPrice` are in rupees (the backend multiplies by 100); `sort`
  // is one of the storefront sorts, e.g. 'price_asc' or 'rating'. The shopping
  // assistant uses these to turn "shoes under 1000" into a real filtered query.
  Future<List<Product>> searchProducts(String query, {String? categoryId, int? minPrice, int? maxPrice, String? sort}) async {
    final data = await ApiClient.instance.get('/products', query: {
      if (query.isNotEmpty) 'search': query.length > 100 ? query.substring(0, 100) : query,
      'categoryId': ?categoryId,
      'minPrice': ?minPrice?.toString(),
      'maxPrice': ?maxPrice?.toString(),
      'sort': ?sort,
    });
    return (data as List).map((e) => Product.fromJson(e as Map<String, dynamic>)).toList();
  }

  /// The shopping assistant: one plain sentence ("mujhe white jute lene hain
  /// aur 1500 ka mera budget hai") in, real catalog products out, together
  /// with how the sentence was read so the screen can show it back.
  Future<AssistantReply> assistantSearch(String sentence) async {
    final query = sentence.trim();
    final data = await ApiClient.instance.post('/products/assist', data: {'query': query.length > 200 ? query.substring(0, 200) : query}) as Map<String, dynamic>;
    return AssistantReply.fromJson(data);
  }

  /// Photo search: the products that look most like [photo], best first.
  /// `confident` is false when nothing is close, so the screen can say
  /// "closest matches" rather than "results".
  Future<({List<Product> products, bool confident})> visualSearch(XFile photo) async {
    final form = FormData.fromMap({'image': await imagePart(photo)});
    // The first photo search after the server starts also loads the model.
    final data = await ApiClient.instance.post('/products/visual-search', data: form, timeout: const Duration(seconds: 90)) as Map<String, dynamic>;
    return (
      products: (data['products'] as List).map((e) => Product.fromJson(e as Map<String, dynamic>)).toList(),
      confident: data['confident'] == true,
    );
  }

  Future<Product> productDetails(String id) async {
    final data = await ApiClient.instance.get('/products/$id');
    return Product.fromJson(data as Map<String, dynamic>);
  }
}
