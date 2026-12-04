import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:uuid/uuid.dart';
import '../../core/api_client.dart';
import '../../core/app_colors.dart';
import '../../l10n/tr.dart';
import '../../models/address.dart';
import '../../models/coupon.dart';
import '../../providers/auth_provider.dart';
import '../../providers/cart_provider.dart';
import '../../services/online_payment.dart';
import '../../providers/shop_provider.dart';
import '../../widgets/app_network_image.dart';
import '../../widgets/checkout_stepper.dart';
import '../../widgets/price_tag.dart';
import '../../widgets/primary_button.dart';
import '../orders/order_placed_screen.dart';
import 'checkout_payment_screen.dart';

class OrderSummaryScreen extends StatefulWidget {
  const OrderSummaryScreen({super.key, required this.addressId, required this.method});

  final String addressId;
  final PaymentMethod method;

  @override
  State<OrderSummaryScreen> createState() => _OrderSummaryScreenState();
}

class _OrderSummaryScreenState extends State<OrderSummaryScreen> {
  bool _placing = false;
  String? _error;
  final _couponController = TextEditingController();
  Coupon? _appliedCoupon;
  String? _couponError;
  bool _applying = false;
  // One key per checkout attempt: a retry after a timeout/network error
  // reuses it, so the backend returns the existing order instead of
  // creating a duplicate.
  final _checkoutKey = const Uuid().v4();

  // The address picked on step 1, shown back before the order is placed.
  Address? _address;
  // Set once the server has Razorpay keys: UPI / card / net banking then go
  // through the real Razorpay checkout instead of the dev-only DEMO method.
  bool _online = false;
  // An online order already placed (stock held for 30 minutes) whose payment
  // was cancelled or failed; the button then pays for it instead of placing
  // a second order.
  String? _unpaidOrderId;

  @override
  void initState() {
    super.initState();
    ApiClient.instance.onlinePayments().then((on) {
      if (mounted) setState(() => _online = on);
    });
    ApiClient.instance.get('/addresses').then((data) {
      final match = (data as List).map((e) => Address.fromJson(e as Map<String, dynamic>)).where((a) => a.id == widget.addressId);
      if (mounted && match.isNotEmpty) setState(() => _address = match.first);
    }).catchError((_) {});
  }

  @override
  void dispose() {
    _couponController.dispose();
    super.dispose();
  }

  String _methodLabel(BuildContext context) => context.tr(switch (widget.method) {
        PaymentMethod.wallet => 'checkout.payment.wallet',
        PaymentMethod.cod => 'checkout.payment.cod',
        PaymentMethod.razorpay => 'checkout.payment.upi',
      });

  Widget _reviewRow(IconData icon, String title, String body) => Padding(
        padding: const EdgeInsets.only(bottom: 10),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Icon(icon, size: 18, color: AppColors.textSecondary),
          const SizedBox(width: 10),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(title, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13)),
              const SizedBox(height: 2),
              Text(body, style: TextStyle(fontSize: 12.5, color: AppColors.textSecondary)),
            ]),
          ),
        ]),
      );

  /// UPI / card / net banking: the real Razorpay checkout when the server has
  /// keys; otherwise the dev server's own 'DEMO' method (accepted only in
  /// DEMO_MODE, and the payment step hides these tiles on the live server).
  String get _backendMethod => switch (widget.method) {
        PaymentMethod.wallet => 'WALLET',
        PaymentMethod.cod => 'COD',
        PaymentMethod.razorpay => _online ? 'RAZORPAY' : 'DEMO',
      };

  /// Opens Razorpay for an order placed with RAZORPAY; on success shows the
  /// order placed screen, otherwise keeps the order so "Pay now" can retry.
  Future<void> _payOnline(String orderId) async {
    final user = context.read<AuthProvider>().user;
    try {
      await payOrderOnline(orderId, phone: user?.phone, email: user?.email, name: user?.rawName);
      if (!mounted) return;
      Navigator.of(context).pushAndRemoveUntil(
        MaterialPageRoute(builder: (_) => OrderPlacedScreen(orderId: orderId)),
        (route) => route.isFirst,
      );
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _unpaidOrderId = orderId;
        _error = context.tr('checkout.pay.not_completed', {'reason': e.toString()});
      });
    }
  }

  int _estimatedDiscount(int subtotalPaise) {
    final c = _appliedCoupon;
    if (c == null) return 0;
    var discount = c.discountType == 'PERCENT' ? (subtotalPaise * c.value / 100).floor() : c.value;
    if (c.maxDiscountPaise != null) discount = discount > c.maxDiscountPaise! ? c.maxDiscountPaise! : discount;
    return discount > subtotalPaise ? subtotalPaise : discount;
  }

  Future<void> _applyCoupon(int subtotalPaise) async {
    setState(() => _couponError = null);
    final code = _couponController.text.trim().toUpperCase();
    if (code.isEmpty) return;
    final shop = context.read<ShopProvider>();
    setState(() => _applying = true);
    // Always refetch: the cached list may be stale (new, expired or
    // deactivated coupons).
    await shop.loadCoupons();
    if (!mounted) return;
    setState(() => _applying = false);
    if (shop.couponsError != null) {
      setState(() => _couponError = shop.couponsError);
      return;
    }
    final match = shop.coupons.where((c) => c.code == code).toList();
    if (match.isEmpty) {
      setState(() => _couponError = context.tr('checkout.coupon.invalid'));
      return;
    }
    if (subtotalPaise < match.first.minOrderPaise) {
      setState(() => _couponError = context.tr('checkout.coupon.min_order', {'amount': formatPaise(match.first.minOrderPaise)}));
      return;
    }
    setState(() => _appliedCoupon = match.first);
  }

  Future<void> _placeOrder(CartProvider cart) async {
    setState(() {
      _placing = true;
      _error = null;
    });
    try {
      final order = await ApiClient.instance.post('/orders', data: {
        'items': cart.items.where((i) => i.available).map((i) => {'productId': i.product.id, 'quantity': i.quantity, 'size': ?i.size, 'color': ?i.color, 'grade': ?i.grade}).toList(),
        'addressId': widget.addressId,
        'paymentMethod': _backendMethod,
        if (_appliedCoupon != null) 'couponCode': _appliedCoupon!.code,
        'checkoutKey': _checkoutKey,
      }) as Map<String, dynamic>;
      await cart.load();
      if (!mounted) return;
      if (order['status'] == 'PENDING_PAYMENT') {
        await _payOnline(order['id'] as String);
        return;
      }
      Navigator.of(context).pushAndRemoveUntil(
        MaterialPageRoute(builder: (_) => OrderPlacedScreen(orderId: order['id'] as String)),
        (route) => route.isFirst,
      );
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _placing = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final cart = context.watch<CartProvider>();
    final discountPaise = _estimatedDiscount(cart.subtotalPaise);
    // Delivery follows the admin's slabs, charged on the post-coupon amount
    // exactly like the Backend does when the order is placed.
    final deliveryFeePaise = context.watch<ShopProvider>().deliveryChargeFor(cart.subtotalPaise - discountPaise);
    final totalPaise = cart.subtotalPaise + deliveryFeePaise - discountPaise;
    return Scaffold(
      appBar: AppBar(title: Text(context.tr('checkout.title'))),
      body: SafeArea(
        child: Column(
          children: [
            const CheckoutStepper(step: 3),
            Expanded(
              child: ListView(
                padding: const EdgeInsets.symmetric(horizontal: 16),
                children: [
                  if (_address != null)
                    _reviewRow(Icons.location_on_outlined, context.tr('checkout.summary.deliver_to'),
                        '${_address!.name} · ${_address!.phone}\n${_address!.line1}, ${_address!.city}, ${_address!.state} - ${_address!.postalCode}'),
                  _reviewRow(Icons.payments_outlined, context.tr('checkout.summary.pay_with'), _methodLabel(context)),
                  const Divider(height: 20),
                  Text(context.tr('checkout.summary.title'), style: TextStyle(fontWeight: FontWeight.w700, fontSize: 15)),
                  const SizedBox(height: 10),
                  ...cart.items.where((i) => i.available).map((item) => Padding(
                        padding: const EdgeInsets.only(bottom: 10),
                        child: Row(
                          children: [
                            ClipRRect(
                              borderRadius: BorderRadius.circular(8),
                              child: item.product.image.isEmpty
                                  ? Container(width: 48, height: 48, color: AppColors.background, child: const Icon(Icons.image_outlined, size: 20))
                                  : AppNetworkImage(item.product.image, width: 48, height: 48),
                            ),
                            const SizedBox(width: 10),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text('${item.product.name} × ${item.quantity}', maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 13.5)),
                                  if (item.variantText.isNotEmpty) Text(item.variantLabel(context), style: TextStyle(fontSize: 12, color: AppColors.textSecondary)),
                                ],
                              ),
                            ),
                            Text(formatPaise(item.lineTotalPaise), style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13.5)),
                          ],
                        ),
                      )),
                  const Divider(height: 24),
                  Text(context.tr('checkout.coupon.title'), style: TextStyle(fontWeight: FontWeight.w700, fontSize: 15)),
                  const SizedBox(height: 10),
                  if (_appliedCoupon != null)
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                      decoration: BoxDecoration(color: AppColors.success.withValues(alpha: 0.1), borderRadius: BorderRadius.circular(10)),
                      child: Row(
                        children: [
                          const Icon(Icons.local_offer_rounded, color: AppColors.success, size: 18),
                          const SizedBox(width: 8),
                          Expanded(child: Text(context.tr('checkout.coupon.applied', {'code': _appliedCoupon!.code, 'summary': _appliedCoupon!.summaryOf(context)}), style: const TextStyle(color: AppColors.success, fontSize: 12.5, fontWeight: FontWeight.w600))),
                          GestureDetector(onTap: () => setState(() => _appliedCoupon = null), child: const Icon(Icons.close, size: 18, color: AppColors.success)),
                        ],
                      ),
                    )
                  else
                    Row(
                      children: [
                        Expanded(
                          child: TextField(
                            controller: _couponController,
                            textCapitalization: TextCapitalization.characters,
                            decoration: InputDecoration(hintText: context.tr('checkout.coupon.hint')),
                          ),
                        ),
                        const SizedBox(width: 10),
                        OutlinedButton(onPressed: _applying ? null : () => _applyCoupon(cart.subtotalPaise), child: Text(context.tr('checkout.coupon.apply'))),
                      ],
                    ),
                  if (_couponError != null) Padding(padding: const EdgeInsets.only(top: 6), child: Text(_couponError!, style: const TextStyle(color: AppColors.danger, fontSize: 12))),
                  const Divider(height: 24),
                  Text(context.tr('checkout.summary.price_details'), style: TextStyle(fontWeight: FontWeight.w700, fontSize: 15)),
                  const SizedBox(height: 10),
                  _PriceRow(label: context.tr('checkout.summary.items_total'), value: formatPaise(cart.subtotalPaise)),
                  _PriceRow(label: context.tr('checkout.summary.delivery_fee'), value: deliveryFeePaise == 0 ? context.tr('checkout.summary.free') : formatPaise(deliveryFeePaise), valueColor: deliveryFeePaise == 0 ? AppColors.success : null),
                  if (discountPaise > 0) _PriceRow(label: context.tr('checkout.summary.coupon_discount'), value: '-${formatPaise(discountPaise)}', valueColor: AppColors.success),
                  const Divider(height: 24),
                  _PriceRow(label: context.tr('checkout.summary.total_amount'), value: formatPaise(totalPaise), bold: true),
                  if (_error != null) Padding(padding: const EdgeInsets.only(top: 10), child: Text(_error!, style: const TextStyle(color: AppColors.danger))),
                  const SizedBox(height: 16),
                ],
              ),
            ),
            SafeArea(
              top: false,
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 6, 16, 12),
                child: _unpaidOrderId != null
                    ? PrimaryButton(label: context.tr('checkout.pay.pay_now'), loading: _placing, onPressed: () async {
                        setState(() {
                          _placing = true;
                          _error = null;
                        });
                        await _payOnline(_unpaidOrderId!);
                        if (mounted) setState(() => _placing = false);
                      })
                    : PrimaryButton(label: context.tr('checkout.summary.place_order'), loading: _placing, onPressed: cart.items.isEmpty || cart.hasUnavailable || cart.loading ? null : () => _placeOrder(cart)),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _PriceRow extends StatelessWidget {
  const _PriceRow({required this.label, required this.value, this.bold = false, this.valueColor});
  final String label;
  final String value;
  final bool bold;
  final Color? valueColor;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 3),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Text(label, style: TextStyle(fontSize: bold ? 15 : 13.5, fontWeight: bold ? FontWeight.w700 : FontWeight.w400, color: bold ? AppColors.textPrimary : AppColors.textSecondary)),
          Text(value, style: TextStyle(fontSize: bold ? 16 : 13.5, fontWeight: FontWeight.w700, color: valueColor ?? AppColors.textPrimary)),
        ],
      ),
    );
  }
}
