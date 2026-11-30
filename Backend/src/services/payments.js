import Razorpay from 'razorpay';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { requireThat } from '../lib/rules.js';
// Whether online payments can be taken at all (the same check gateway() makes).
export function gatewayConfigured() {
  return !!(process.env.RAZORPAY_KEY_ID?.startsWith('rzp_test_') && process.env.RAZORPAY_KEY_SECRET);
}
export function gateway() {
  requireThat(process.env.RAZORPAY_KEY_ID?.startsWith('rzp_test_') && process.env.RAZORPAY_KEY_SECRET, 503, 'Razorpay test credentials are not configured');
  return new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET });
}
// ---------- Razorpay Route: paying sellers their share ----------
// Off until the client's Razorpay account has Route activated and
// RAZORPAY_ROUTE_ENABLED=true is set. Each seller needs a Route linked account
// (acc_...), created in the Razorpay dashboard and saved on Seller payouts.
// Until then the admin pays by bank/UPI and records the reference.
export function routeConfigured() {
  return process.env.RAZORPAY_ROUTE_ENABLED === 'true' && !!process.env.RAZORPAY_KEY_ID && !!process.env.RAZORPAY_KEY_SECRET;
}
/// Moves `amountPaise` to a seller's linked account and returns the transfer
/// id. An online order's money is split straight off its captured payment; a
/// COD order (no Razorpay payment) is paid from NTSA's Razorpay balance.
export async function transferToSeller({ account, amountPaise, paymentId, notes }) {
  const rzp = gateway();
  const transfer = { account, amount: amountPaise, currency: 'INR', notes };
  if (paymentId) {
    const result = await rzp.payments.transfer(paymentId, { transfers: [transfer] });
    return result.items?.[0]?.id;
  }
  return (await rzp.transfers.create(transfer)).id;
}
export function validSignature(orderId, paymentId, signature, secret) {
  if (!/^[a-f0-9]{64}$/i.test(signature)) return false;
  const expected = createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest();
  return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}
