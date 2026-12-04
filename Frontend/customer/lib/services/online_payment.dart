import 'dart:async';
import 'package:razorpay_flutter/razorpay_flutter.dart';
import '../core/api_client.dart';

/// Thrown when the shopper closes the Razorpay sheet or the payment fails.
/// [cancelled] tells the two apart so a closed sheet isn't shown as an error.
class PaymentNotCompleted implements Exception {
  PaymentNotCompleted(this.message, {this.cancelled = false});
  final String message;
  final bool cancelled;
  @override
  String toString() => message;
}

/// Pays an order that was placed with paymentMethod RAZORPAY (it waits as
/// PENDING_PAYMENT for 30 minutes): asks the server for the Razorpay order,
/// opens Razorpay's checkout (UPI / card / net banking), then has the server
/// verify the signature and the captured amount. Resolves to the paid order.
Future<Map<String, dynamic>> payOrderOnline(String orderId, {String? phone, String? email, String? name}) async {
  final start = await ApiClient.instance.post('/orders/$orderId/payment') as Map<String, dynamic>;
  final result = await _openCheckout({
    'key': start['key'],
    'order_id': start['orderId'],
    'amount': start['amount'],
    'currency': start['currency'] ?? 'INR',
    'name': 'NTSA',
    'description': 'Order #${orderId.substring(0, orderId.length < 10 ? orderId.length : 10).toUpperCase()}',
    'prefill': {'contact': ?phone, 'email': ?email, 'name': ?name},
    'theme': {'color': '#062C41'},
    'retry': {'enabled': true, 'max_count': 3},
  });
  return await ApiClient.instance.post('/orders/$orderId/payment/verify', data: {'paymentId': result.paymentId, 'signature': result.signature}) as Map<String, dynamic>;
}

Future<PaymentSuccessResponse> _openCheckout(Map<String, dynamic> options) {
  final razorpay = Razorpay();
  final done = Completer<PaymentSuccessResponse>();
  razorpay.on(Razorpay.EVENT_PAYMENT_SUCCESS, (PaymentSuccessResponse r) {
    if (!done.isCompleted) done.complete(r);
  });
  razorpay.on(Razorpay.EVENT_PAYMENT_ERROR, (PaymentFailureResponse r) {
    if (done.isCompleted) return;
    // Code 2 is Razorpay's "payment cancelled by user".
    final cancelled = r.code == Razorpay.PAYMENT_CANCELLED;
    done.completeError(PaymentNotCompleted(cancelled ? 'Payment cancelled' : (r.message?.isNotEmpty == true ? r.message! : 'Payment failed'), cancelled: cancelled));
  });
  razorpay.on(Razorpay.EVENT_EXTERNAL_WALLET, (ExternalWalletResponse r) {
    if (!done.isCompleted) done.completeError(PaymentNotCompleted('Please pay with UPI, card or net banking'));
  });
  razorpay.open(options);
  return done.future.whenComplete(razorpay.clear);
}
