import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import '../../core/api_client.dart';
import '../../core/app_colors.dart';
import '../../l10n/tr.dart';
import '../../providers/cart_provider.dart';
import '../../widgets/checkout_stepper.dart';
import '../../widgets/price_tag.dart';
import '../../widgets/primary_button.dart';
import 'order_summary_screen.dart';

enum PaymentMethod { razorpay, wallet, cod }

class CheckoutPaymentScreen extends StatefulWidget {
  const CheckoutPaymentScreen({super.key, required this.addressId});

  final String addressId;

  @override
  State<CheckoutPaymentScreen> createState() => _CheckoutPaymentScreenState();
}

class _CheckoutPaymentScreenState extends State<CheckoutPaymentScreen> {
  PaymentMethod _method = PaymentMethod.cod;
  // UPI, card and net banking all go through the same gateway method; this
  // only tracks which tile the shopper picked.
  String _gatewayTile = 'upi';
  int? _walletBalance;
  // The gateway tiles open the Razorpay checkout; hidden (COD / wallet only)
  // while the server has no Razorpay keys.
  bool _onlinePayments = false;

  @override
  void initState() {
    super.initState();
    ApiClient.instance.get('/wallet').then((data) {
      if (data != null && mounted) setState(() => _walletBalance = (data['balancePaise'] as num?)?.toInt() ?? 0);
    }).catchError((_) {});
    // UPI / card / net banking are offered once the server has Razorpay keys
    // (or on a dev server in demo mode).
    Future.wait([ApiClient.instance.onlinePayments(), ApiClient.instance.demoMode()]).then((r) {
      if (mounted) setState(() => _onlinePayments = r[0] || r[1]);
    });
  }

  void _pickGateway(String tile) => setState(() {
        _method = PaymentMethod.razorpay;
        _gatewayTile = tile;
      });

  @override
  Widget build(BuildContext context) {
    // Coupons are applied on the next step, so this is an upper bound.
    final totalPaise = context.watch<CartProvider>().subtotalPaise;
    final walletUsable = _walletBalance != null && _walletBalance! >= totalPaise;
    // The balance may have loaded (or the cart changed) after Wallet was picked.
    var method = _method == PaymentMethod.wallet && !walletUsable ? PaymentMethod.cod : _method;
    if (method == PaymentMethod.razorpay && !_onlinePayments) method = PaymentMethod.cod;
    return Scaffold(
      appBar: AppBar(title: Text(context.tr('checkout.title'))),
      body: SafeArea(
        child: Column(
          children: [
            const CheckoutStepper(step: 2),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
              child: Align(alignment: Alignment.centerLeft, child: Text(context.tr('checkout.payment.select'), style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15))),
            ),
            Expanded(
              child: ListView(
                padding: const EdgeInsets.symmetric(horizontal: 16),
                children: [
                  if (_onlinePayments) ...[
                    _PaymentTile(
                      icon: Icons.qr_code_rounded,
                      title: context.tr('checkout.payment.upi'),
                      selected: method == PaymentMethod.razorpay && _gatewayTile == 'upi',
                      onTap: () => _pickGateway('upi'),
                    ),
                    _PaymentTile(
                      icon: Icons.credit_card_rounded,
                      title: context.tr('checkout.payment.card'),
                      selected: method == PaymentMethod.razorpay && _gatewayTile == 'card',
                      onTap: () => _pickGateway('card'),
                    ),
                    _PaymentTile(
                      icon: Icons.account_balance_rounded,
                      title: context.tr('checkout.payment.netbanking'),
                      selected: method == PaymentMethod.razorpay && _gatewayTile == 'netbanking',
                      onTap: () => _pickGateway('netbanking'),
                    ),
                  ],
                  _PaymentTile(
                    icon: Icons.account_balance_wallet_rounded,
                    title: context.tr('checkout.payment.wallet'),
                    subtitle: _walletBalance == null
                        ? context.tr('checkout.payment.balance_unavailable')
                        : context.tr(walletUsable ? 'checkout.payment.balance' : 'checkout.payment.balance_insufficient', {'amount': formatPaise(_walletBalance!)}),
                    selected: method == PaymentMethod.wallet,
                    onTap: walletUsable ? () => setState(() => _method = PaymentMethod.wallet) : null,
                  ),
                  _PaymentTile(
                    icon: Icons.payments_outlined,
                    title: context.tr('checkout.payment.cod'),
                    selected: method == PaymentMethod.cod,
                    onTap: () => setState(() => _method = PaymentMethod.cod),
                  ),
                  const SizedBox(height: 12),
                  Container(
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(color: AppColors.success.withValues(alpha: 0.08), borderRadius: BorderRadius.circular(10)),
                    child: Row(children: [
                      const Icon(Icons.verified_user_rounded, color: AppColors.success, size: 18),
                      const SizedBox(width: 8),
                      Expanded(child: Text(context.tr('checkout.payment.secure'), style: const TextStyle(fontSize: 12, color: AppColors.success))),
                    ]),
                  ),
                ],
              ),
            ),
            SafeArea(
              top: false,
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 6, 16, 12),
                child: PrimaryButton(
                  label: context.tr('common.continue'),
                  orange: true,
                  onPressed: () => Navigator.of(context).push(MaterialPageRoute(
                    builder: (_) => OrderSummaryScreen(addressId: widget.addressId, method: method),
                  )),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _PaymentTile extends StatelessWidget {
  const _PaymentTile({required this.icon, required this.title, required this.selected, required this.onTap, this.subtitle});
  final IconData icon;
  final String title;
  final String? subtitle;
  final bool selected;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Opacity(
        opacity: onTap == null ? 0.5 : 1,
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(12),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
            decoration: BoxDecoration(
              color: AppColors.surface,
              borderRadius: BorderRadius.circular(12),
              border: Border.all(color: selected ? AppColors.navy : AppColors.border, width: selected ? 1.6 : 1),
            ),
            child: Row(
              children: [
                Icon(icon, color: AppColors.navy, size: 20),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(title, style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13.5)),
                      if (subtitle != null) Text(subtitle!, style: TextStyle(fontSize: 11.5, color: AppColors.textMuted)),
                    ],
                  ),
                ),
                Icon(selected ? Icons.check_circle_rounded : Icons.circle_outlined, color: selected ? AppColors.navy : AppColors.border),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
