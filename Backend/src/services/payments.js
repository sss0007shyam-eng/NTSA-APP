import Razorpay from 'razorpay';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { requireThat, HttpError } from '../lib/rules.js';
// Test keys (rzp_test_) while trying it out, live keys (rzp_live_) for real money.
const keysSet = () => /^rzp_(test|live)_/.test(process.env.RAZORPAY_KEY_ID || '') && !!process.env.RAZORPAY_KEY_SECRET;
// Whether online payments can be taken at all (the same check gateway() makes).
export function gatewayConfigured() {
  return keysSet();
}
export function gateway() {
  requireThat(keysSet(), 503, 'Razorpay keys are not configured on the server');
  return new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET });
}
// Razorpay's own reason, for the admin to read.
const why = e => e?.error?.description || e?.error?.reason || e?.message || 'unknown error';
export const razorpayError = (e, what) => new HttpError(502, `Razorpay could not ${what}: ${why(e)}`);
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
    try {
      const result = await rzp.payments.transfer(paymentId, { transfers: [transfer] });
      return result.items?.[0]?.id;
    } catch (e) {
      // Razorpay refuses a split off a payment once part of it was refunded
      // (a returned item). Pay from NTSA's balance instead; if that fails too,
      // the first reason is the one worth showing.
      try { return (await rzp.transfers.create(transfer)).id; } catch { throw e; }
    }
  }
  return (await rzp.transfers.create(transfer)).id;
}

// ---------- Opening a seller's Route linked account from the admin panel ----------
// The same details the seller was added with (GST, PAN, address, bank) go to
// Razorpay in three calls: the account, its one stakeholder (the owner), and
// the Route product with the bank account settlements go to. Each id is saved
// as soon as it exists, so a failed step can simply be retried and carries on
// from where it stopped. Razorpay then checks the bank (penny drop, ~15 min)
// and reviews; refreshLinkedAccount() reads where that has got to.
export async function openLinkedAccount(seller, save) {
  const rzp = gateway();
  const missing = ['email', 'phone', 'businessType', 'address', 'city', 'state', 'pincode', 'bankAccount', 'bankIfsc', 'bankHolder'].filter(k => !seller[k]);
  requireThat(!missing.length, 400, `Fill in the seller's ${missing.join(', ')} first (Sellers → Edit)`);
  const phone = String(seller.phone).replace(/\D/g, '').slice(-10);
  const pan = (seller.panNumber || '').toUpperCase();
  // A personal PAN (4th letter P) belongs to the owner, a business PAN to the account.
  const personalPan = /^[A-Z]{3}P[A-Z][0-9]{4}[A-Z]$/.test(pan);
  const pad = (s, n) => (s.length >= n ? s : `${s} ${seller.ownerName || 'Shop'}`).slice(0, 200);
  let { razorpayAccountId: accountId, razorpayStakeholderId: stakeholderId, razorpayProductId: productId } = seller;
  if (!accountId) {
    try {
      const account = await rzp.accounts.create({
        email: seller.email, phone, type: 'route', legal_business_name: pad(seller.shopName, 4),
        business_type: seller.businessType, contact_name: pad(seller.ownerName || seller.shopName, 4),
        profile: { category: 'ecommerce', subcategory: 'ecommerce_marketplace', addresses: { registered: {
          street1: seller.address.slice(0, 100), street2: seller.city.slice(0, 100), city: seller.city.slice(0, 100),
          state: seller.state.toUpperCase().slice(0, 32), postal_code: String(seller.pincode), country: 'IN' } } },
        legal_info: { ...(pan && !personalPan ? { pan } : {}), ...(seller.gstNumber ? { gst: seller.gstNumber.toUpperCase() } : {}) },
        notes: { ntsaSellerId: seller.id },
      });
      accountId = account.id;
      await save({ razorpayAccountId: accountId });
    } catch (e) { throw razorpayError(e, 'open the linked account'); }
  }
  if (!stakeholderId) {
    try {
      const stakeholder = await rzp.stakeholders.create(accountId, {
        name: (seller.ownerName || seller.bankHolder).slice(0, 255), email: seller.email, ...(personalPan ? { kyc: { pan } } : {}),
      });
      stakeholderId = stakeholder.id;
      await save({ razorpayStakeholderId: stakeholderId });
    } catch (e) { throw razorpayError(e, "add the seller's owner"); }
  }
  if (!productId) {
    try {
      productId = (await rzp.products.requestProductConfiguration(accountId, { product_name: 'route', tnc_accepted: true })).id;
      await save({ razorpayProductId: productId });
    } catch (e) { throw razorpayError(e, 'switch on Route for this seller'); }
  }
  try {
    const product = await rzp.products.edit(accountId, productId, {
      settlements: { account_number: seller.bankAccount, ifsc_code: seller.bankIfsc.toUpperCase(), beneficiary_name: seller.bankHolder.slice(0, 120) }, tnc_accepted: true,
    });
    await save({ razorpayStatus: product.activation_status });
    return statusOf(product);
  } catch (e) { throw razorpayError(e, "save the seller's bank account"); }
}
export async function refreshLinkedAccount(seller, save) {
  requireThat(seller.razorpayAccountId && seller.razorpayProductId, 400, 'Connect this seller to Razorpay first');
  try {
    const product = await gateway().products.fetch(seller.razorpayAccountId, seller.razorpayProductId);
    await save({ razorpayStatus: product.activation_status });
    return statusOf(product);
  } catch (e) { throw razorpayError(e, 'read the linked account'); }
}
// What is still needed, in words the admin can act on.
const statusOf = product => ({
  status: product.activation_status,
  needs: (product.requirements || []).map(r => [r.field_reference, r.reason_code].filter(Boolean).join(': ')).filter(Boolean),
});

/// Gives an online order's money back to the card / UPI / bank it was paid
/// from. `receipt` makes a retry of the same refund a duplicate Razorpay
/// refuses, instead of a second refund.
export async function refundPayment(paymentId, amountPaise, receipt, notes) {
  try {
    return await gateway().payments.refund(paymentId, { amount: amountPaise, speed: 'normal', receipt: receipt.slice(0, 40), notes });
  } catch (e) { throw razorpayError(e, 'refund the payment'); }
}
export function validSignature(orderId, paymentId, signature, secret) {
  if (!/^[a-f0-9]{64}$/i.test(signature)) return false;
  const expected = createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest();
  return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}
