import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { db, atomic } from '../db.js';
import { config } from '../config.js';
import { checkLimits, deadline, eligible, nextStatus, requireThat, totalFor, MAX_MONEY, holidayExtraDays } from '../lib/rules.js';
import { checkoutSchema } from '../lib/validation.js';
import { variantFor, priceFor } from '../lib/variants.js';
import { notifyOrder } from './firebase.js';
import { trackingLinkFor } from '../lib/courier.js';
import { sendRefundPayout } from './payouts.js';
import { gatewayConfigured, refundPayment } from './payments.js';
import { resolveTerms, snapshot } from '../lib/payout.js';
// Every item carries its own seller's shop name (null = NTSA's own stock)
// and the product's photo, so anyone looking at an order -- the admin
// list, a customer's own order, a packing slip -- can tell whose product
// they're looking at, and what it actually looks like. The product itself
// might since be edited or removed; this is a live join, not a snapshot,
// so a since-changed photo is what shows (same as the name already works).
// The courier partner comes along so the Track link can be built from its
// template on the way out, rather than being frozen onto the order when the
// shipment was booked.
export const orderInclude = { items: { orderBy: { id: 'asc' }, include: { refund: true, seller: { select: { shopName: true } }, product: { select: { images: true, hsn: true, attributes: true } } } }, events: { orderBy: { occurredAt: 'asc' } }, courierPartner: { select: { id: true, name: true, trackingUrlTemplate: true, contactPhone: true, contactEmail: true } } };
export const ownerWhere = actor => actor.role === 'ADMIN' ? {} : actor.role === 'CUSTOMER' ? { userId: actor.id } : { vendorId: actor.id };
export function publicOrder(order) {
  const { deliveryOtpHash, deliveryOtpExpiresAt, deliveryOtpAttempts, courierPartner, ...safe } = order;
  // Everyone reading an order -- customer, seller, support -- gets one
  // `trackingUrl` and doesn't care where it came from: the partner's current
  // template, or a link typed on this order to override it.
  safe.trackingUrl = trackingLinkFor(order);
  safe.courier = courierPartner ? { id: courierPartner.id, name: courierPartner.name, contactPhone: courierPartner.contactPhone, contactEmail: courierPartner.contactEmail } : null;
  // `refundExpiresAt` goes to the app so the customer can see the return clock
  // counting down, not just a button that silently appears and vanishes.
  // `refundWindowHours` lets the app say the policy up front ("2-hour return").
  // The seller's payout (commission, charges, when they were paid) is between
  // NTSA and the seller -- it never rides along on an order anyone can read.
  safe.items = safe.items.map(({ product, seller, payout, sellerPayoutPaise, paidOutAt, paidOutRef, paidOutVia, ...item }) => ({ ...item, image: product?.images?.[0] ?? null, sellerName: seller?.shopName ?? null, refundEligible: eligible(item, order), refundExpiresAt: eligible(item, order) ? item.refundExpiresAt : null, refundWindowHours: item.refundWindowHours }));
  safe.refundEligible = safe.items.some(item => item.refundEligible);
  // The journey, without the webhook bookkeeping.
  safe.events = (order.events || []).map(({ id, status, title, location, note, source, occurredAt }) => ({ id, status, title, location, note, source, occurredAt }));
  return safe;
}
export async function ownedOrder(actor, id, client = db) {
  const order = await client.order.findFirst({ where: { id, ...ownerWhere(actor) }, include: orderInclude });
  requireThat(order, 404, 'Order not found'); return order;
}
/// What delivery costs for a given goods total: the tightest slab the order
/// falls under (so a 80-rupee order pays the "below 100" rate, not the
/// "below 500" one). Above every slab, delivery is free.
export async function deliveryChargeFor(goodsPaise, client = db) {
  const rules = await client.deliveryRule.findMany({ where: { belowPaise: { gt: goodsPaise } }, orderBy: { belowPaise: 'asc' }, take: 1 });
  return rules[0]?.chargePaise ?? 0;
}
// The baseline delivery estimate quoted at checkout, before any holiday delay.
const STANDARD_DELIVERY_DAYS = 7;
// A delivery destination is refused if its PIN code or its city/area is on the
// admin's block list -- the same check for saving an address and placing an
// order, so a blocked area is caught the moment a customer types it in.
export async function assertDeliverable(client, address) {
  requireThat(!await client.blockedPincode.findUnique({ where: { pincode: address.postalCode } }), 400, `We are not delivering to PIN code ${address.postalCode} right now`);
  const city = (address.city || '').trim().toLowerCase();
  if (city) requireThat(!await client.blockedArea.findUnique({ where: { name: city } }), 400, `We are not delivering to ${address.city} right now`);
}
export async function checkout(actor, input) {
  const data = checkoutSchema.parse(input);
  requireThat(data.paymentMethod !== 'DEMO' || config.DEMO_MODE, 400, 'Demo payments are disabled');
  requireThat(actor.role === 'CUSTOMER' || data.paymentMethod !== 'WALLET', 400, 'Vendor wallet payments are unavailable');
  return atomic(async tx => {
    const existing = await tx.order.findUnique({ where: { checkoutKey: data.checkoutKey }, include: orderInclude });
    if (existing) {
      requireThat(existing.userId === actor.id || existing.vendorId === actor.id, 409, 'Checkout key already used');
      return publicOrder(existing);
    }
    let address = data.address;
    if (actor.role === 'CUSTOMER') {
      address = await tx.address.findFirst({ where: { id: data.addressId || '', userId: actor.id } });
      requireThat(address, 400, 'Select one of your delivery addresses');
    }
    requireThat(address, 400, 'A delivery address is required');
    // Areas blocked for repeated fraud can't be ordered to at all.
    await assertDeliverable(tx, address);
    // Wholesale-only stock stays out of the shopping app, and retail-only
    // stock out of the wholesale portal, at checkout as well as in the lists.
    const forSale = actor.role === 'VENDOR' ? ['WHOLESALE', 'BOTH'] : ['RETAIL', 'BOTH'];
    const products = await tx.product.findMany({ where: { id: { in: data.items.map(i => i.productId) }, active: true, audience: { in: forSale } } });
    const items = data.items.map(i => {
      const p = products.find(p => p.id === i.productId);
      requireThat(p && p.stock >= i.quantity, 409, 'A product is unavailable or has insufficient stock');
      // Customers and wholesale buyers alike must pick every option.
      const { size, color, grade } = variantFor(p, i.size, i.color, i.grade);
      const price = priceFor(p, size, color, grade);
      // sellerId is copied on so the sale stays with that shop even if the
      // product is edited or taken down later.
      return { productId: p.id, sellerId: p.sellerId, quantity: i.quantity, name: p.name, size: size || null, color: color || null, grade: grade || null, unitPaise: actor.role === 'VENDOR' ? price.wholesalePaise : price.pricePaise, refundWindowHours: p.refundWindowHours };
    });
    const subtotalPaise = totalFor(items);
    if (actor.role === 'VENDOR') {
      const vendor = await tx.vendor.findUnique({ where: { id: actor.id }, include: { limits: true } });
      requireThat(vendor?.enabled && !vendor.deleted, 403, 'Vendor account disabled');
      checkLimits(subtotalPaise, vendor.limits);
    }
    // Wholesale pricing is already discounted, so retail coupons only apply
    // to customer checkouts.
    let discountPaise = 0;
    if (data.couponCode && actor.role === 'CUSTOMER') {
      const coupon = await tx.coupon.findUnique({ where: { code: data.couponCode } });
      requireThat(coupon && coupon.active, 400, 'Invalid or expired coupon');
      requireThat(!coupon.expiresAt || coupon.expiresAt > new Date(), 400, 'This coupon has expired');
      requireThat(coupon.usageLimit === null || coupon.usedCount < coupon.usageLimit, 400, 'This coupon has been fully redeemed');
      requireThat(subtotalPaise >= coupon.minOrderPaise, 400, `This coupon needs a minimum order of ${(coupon.minOrderPaise / 100).toFixed(2)}`);
      discountPaise = coupon.discountType === 'PERCENT' ? Math.floor((subtotalPaise * coupon.value) / 100) : coupon.value;
      if (coupon.maxDiscountPaise) discountPaise = Math.min(discountPaise, coupon.maxDiscountPaise);
      discountPaise = Math.min(discountPaise, subtotalPaise);
      const claimed = await tx.coupon.updateMany({ where: { id: coupon.id, usageLimit: coupon.usageLimit === null ? undefined : { gt: coupon.usedCount } }, data: { usedCount: { increment: 1 } } });
      requireThat(claimed.count === 1, 409, 'This coupon was just redeemed by someone else; please retry');
    }
    // Delivery is charged on what the buyer actually pays for the goods.
    const goodsPaise = subtotalPaise - discountPaise;
    const deliveryPaise = await deliveryChargeFor(goodsPaise, tx);
    const totalPaise = goodsPaise + deliveryPaise;
    for (const item of items) {
      const changed = await tx.product.updateMany({ where: { id: item.productId, active: true, stock: { gte: item.quantity } }, data: { stock: { decrement: item.quantity } } });
      requireThat(changed.count === 1, 409, 'Stock changed; please try again');
    }
    // A standard delivery promise, pushed back if any item's seller is on
    // holiday -- a 2-day holiday turns a 7-day estimate into 9. The admin can
    // still override the exact date later.
    const sellerIds = [...new Set(items.map(i => i.sellerId).filter(Boolean))];
    const holidaySellers = sellerIds.length ? await tx.seller.findMany({ where: { id: { in: sellerIds } }, select: { onHoliday: true, holidayStart: true, holidayDays: true } }) : [];
    const extraDays = holidaySellers.reduce((max, s) => Math.max(max, holidayExtraDays(s)), 0);
    const expectedDeliveryAt = new Date(Date.now() + (STANDARD_DELIVERY_DAYS + extraDays) * 86400000);
    // Freeze what each seller line pays out under today's charges, so the
    // admin changing a commission or GST later never rewrites this sale.
    if (sellerIds.length) {
      const [store, sellerTerms] = await Promise.all([
        tx.settings.findUnique({ where: { id: 'singleton' }, select: { payoutTerms: true } }),
        tx.seller.findMany({ where: { id: { in: sellerIds } }, select: { id: true, commissionPercent: true, payoutTerms: true } }),
      ]);
      for (const item of items) {
        if (!item.sellerId) continue;
        const { terms } = resolveTerms(store?.payoutTerms, sellerTerms.find(s => s.id === item.sellerId), products.find(p => p.id === item.productId)?.payoutTerms);
        Object.assign(item, snapshot(item.unitPaise, item.quantity, terms));
      }
    }
    const order = await tx.order.create({ data: {
      ...ownerWhere(actor), address: JSON.parse(JSON.stringify(address)), checkoutKey: data.checkoutKey,
      paymentMethod: data.paymentMethod, totalPaise, deliveryPaise, discountPaise, couponCode: discountPaise > 0 ? data.couponCode : null,
      status: data.paymentMethod === 'RAZORPAY' ? 'PENDING_PAYMENT' : 'PLACED', expectedDeliveryAt,
      items: { create: items },
    }, include: orderInclude });
    // Ordered items leave the customer's saved cart in the same transaction.
    if (actor.role === 'CUSTOMER') await tx.cartItem.deleteMany({ where: { userId: actor.id, OR: items.map(i => ({ productId: i.productId, size: i.size ?? '', color: i.color ?? '', grade: i.grade ?? '' })) } });
    if (data.paymentMethod === 'WALLET') {
      const wallet = await tx.wallet.findUnique({ where: { userId: actor.id } });
      requireThat(wallet, 400, 'Wallet not found');
      const changed = await tx.wallet.updateMany({ where: { id: wallet.id, balancePaise: { gte: totalPaise } }, data: { balancePaise: { decrement: totalPaise } } });
      requireThat(changed.count === 1, 400, 'Insufficient wallet balance');
      await tx.walletTransaction.create({ data: { walletId: wallet.id, amountPaise: -totalPaise, kind: 'PURCHASE', reference: `purchase:${order.id}` } });
    }
    return publicOrder(order);
  });
}
// Cancelling puts everything back: stock, the coupon's redemption and, for a
// wallet order, the money. A buyer may cancel until it has been packed; the
// admin can still cancel a packed or shipped order that comes back.
export const CANCELLABLE_BY_BUYER = ['PENDING_PAYMENT', 'PLACED'];
export async function cancelOrder(actor, id, reason) {
  const order = await atomic(async tx => {
    // A seller can call off an order only when every line in it is theirs
    // -- cancelling someone else's line (another seller's, or NTSA's own)
    // isn't theirs to decide, so a mixed order is the admin's call instead.
    const current = actor.role === 'ADMIN'
      ? await tx.order.findUnique({ where: { id }, include: orderInclude })
      : actor.role === 'SELLER'
        ? await tx.order.findUnique({ where: { id }, include: orderInclude }).then(o => o?.items.length && o.items.every(i => i.sellerId === actor.id) ? o : null)
        : await ownedOrder(actor, id, tx);
    requireThat(current, 404, 'Order not found');
    requireThat(current.status !== 'CANCELLED', 409, 'This order is already cancelled');
    requireThat(current.status !== 'DELIVERED', 400, 'A delivered order cannot be cancelled; ask for a refund instead');
    requireThat(actor.role === 'ADMIN' || CANCELLABLE_BY_BUYER.includes(current.status), 400, 'This order is already being packed; please contact support');
    for (const item of current.items) await tx.product.update({ where: { id: item.productId }, data: { stock: { increment: item.quantity } } });
    if (current.couponCode) await tx.coupon.updateMany({ where: { code: current.couponCode, usedCount: { gt: 0 } }, data: { usedCount: { decrement: 1 } } });
    // A wallet order was paid the moment it was placed, so give it back.
    if (current.paymentMethod === 'WALLET' && current.userId) {
      const wallet = await tx.wallet.findUnique({ where: { userId: current.userId } });
      if (wallet) {
        await tx.wallet.update({ where: { id: wallet.id }, data: { balancePaise: { increment: current.totalPaise } } });
        await tx.walletTransaction.create({ data: { walletId: wallet.id, amountPaise: current.totalPaise, kind: 'REFUND', reference: `cancel:${current.id}` } });
      }
    }
    return tx.order.update({
      where: { id: current.id },
      data: { status: 'CANCELLED', cancelledAt: new Date(), cancelledBy: actor.role, cancelReason: reason || null, refundEligible: false },
      include: orderInclude,
    });
  });
  await notifyOrder(order.userId && await db.user.findUnique({ where: { id: order.userId } }), order);
  return publicOrder(order);
}
export async function changeStatus(id, status) {
  const order = await atomic(async tx => {
    const order = await tx.order.findUnique({ where: { id }, include: orderInclude });
    requireThat(order, 404, 'Order not found');
    requireThat(nextStatus(order.status, status), 400, 'Invalid status transition; delivery requires OTP');
    if (status === 'PACKED') {
      // Every line has to be ready, not just the ones NTSA packs itself --
      // a seller's own stock is their line to pack. NTSA's own lines are
      // implicitly packed the moment the whole order is, since nobody else
      // is responsible for them.
      const pending = [...new Set(order.items.filter(i => i.sellerId && !i.packedAt).map(i => i.seller?.shopName))];
      requireThat(pending.length === 0, 400, `Waiting on ${pending.join(', ')} to pack their item${pending.length > 1 ? 's' : ''} first`);
      await tx.orderItem.updateMany({ where: { orderId: id, sellerId: null, packedAt: null }, data: { packedAt: new Date() } });
    }
    const label = { PACKED: 'Packed and ready to ship', SHIPPED: 'Shipped', OUT_FOR_DELIVERY: 'Out for delivery' }[status];
    await tx.shipmentEvent.create({ data: { orderId: id, status: status === 'PACKED' ? 'UPDATE' : status === 'SHIPPED' ? 'PICKED_UP' : status, title: label, source: 'ADMIN', occurredAt: new Date() } });
    return tx.order.update({ where: { id }, data: { status }, include: orderInclude });
  });
  await notifyOrder(order.userId && await db.user.findUnique({ where: { id: order.userId } }), order);
  return publicOrder(order);
}
function otpHash(id, otp) { return createHmac('sha256', config.JWT_SECRET).update(`${id}:${otp}`).digest('hex'); }
export async function deliveryCode(actor, id) {
  const otp = String(randomInt(100000, 1000000));
  await atomic(async tx => {
    const order = await ownedOrder(actor, id, tx);
    requireThat(order.status === 'OUT_FOR_DELIVERY', 400, 'OTP is available only when out for delivery');
    requireThat(!order.deliveryOtpExpiresAt || order.deliveryOtpExpiresAt <= new Date(), 429, 'An OTP is already active. It expires after 15 minutes');
    await tx.order.update({ where: { id }, data: { deliveryOtpHash: otpHash(id, otp), deliveryOtpExpiresAt: new Date(Date.now() + 15 * 60000), deliveryOtpAttempts: 0 } });
  });
  return { otp, expiresInSeconds: 900 };
}
/// Closes the order as delivered -- starts each line's refund window and clears
/// the OTP. Used when the recipient's OTP is confirmed and when the courier
/// reports delivery.
export async function markDelivered(tx, order, deliveredAt = new Date()) {
  for (const item of order.items) await tx.orderItem.update({ where: { id: item.id }, data: { refundExpiresAt: deadline(deliveredAt, item.refundWindowHours), refundEligible: item.refundWindowHours > 0 } });
  return tx.order.update({ where: { id: order.id }, data: { status: 'DELIVERED', deliveredAt, refundEligible: order.items.some(i => i.refundWindowHours > 0), deliveryOtpHash: null, deliveryOtpExpiresAt: null }, include: orderInclude });
}
export async function deliver(id, otp) {
  const result = await atomic(async tx => {
    const order = await tx.order.findUnique({ where: { id }, include: orderInclude });
    requireThat(order && order.status === 'OUT_FOR_DELIVERY', 400, 'Order is not out for delivery');
    requireThat(order.deliveryOtpHash && order.deliveryOtpExpiresAt > new Date() && order.deliveryOtpAttempts < 5, 400, 'OTP expired or locked; ask recipient for a new OTP');
    if (!timingSafeEqual(Buffer.from(order.deliveryOtpHash, 'hex'), Buffer.from(otpHash(id, otp), 'hex'))) {
      await tx.order.update({ where: { id }, data: { deliveryOtpAttempts: { increment: 1 } } });
      return null;
    }
    await tx.shipmentEvent.create({ data: { orderId: id, status: 'DELIVERED', title: 'Delivered (OTP confirmed)', source: 'ADMIN', occurredAt: new Date() } });
    return markDelivered(tx, order);
  });
  requireThat(result, 400, 'Incorrect delivery OTP');
  await notifyOrder(result.userId && await db.user.findUnique({ where: { id: result.userId } }), result);
  return publicOrder(result);
}
export async function requestRefund(actor, itemId, reason, kind = 'RETURN', exchangeNote = null, refundMethod = 'WALLET', payout = {}) {
  return atomic(async tx => {
    const item = await tx.orderItem.findUnique({ where: { id: itemId }, include: { order: true, refund: true } });
    requireThat(item?.order.userId === actor.id, 404, 'Order item not found');
    requireThat(eligible(item, item.order), 400, 'Refund window has expired or a request already exists');
    const refund = await tx.refund.create({ data: {
      orderItemId: itemId, reason, kind, exchangeNote: exchangeNote || null, refundMethod,
      bankAccount: refundMethod === 'BANK' ? payout.bankAccount || null : null,
      bankIfsc: refundMethod === 'BANK' ? payout.bankIfsc || null : null,
      bankHolder: refundMethod === 'BANK' ? payout.bankHolder || null : null,
      upiId: refundMethod === 'UPI' ? payout.upiId || null : null,
    } });
    await tx.orderItem.update({ where: { id: itemId }, data: { refundEligible: false } });
    await syncEligibility(tx, item.orderId);
    return refund;
  });
}
export async function syncEligibility(tx, orderId) {
  const count = await tx.orderItem.count({ where: { orderId, refundEligible: true, refundExpiresAt: { gt: new Date() }, refund: null } });
  await tx.order.update({ where: { id: orderId }, data: { refundEligible: count > 0 } });
}
// The return's life after it is raised. REJECTED ends it; otherwise it is
// approved, the courier collects it (pickup scheduled -> picked up) and it is
// finished (money already in the wallet for a RETURN, replacement sent for an
// EXCHANGE). Only these forward steps are allowed.
const REFUND_NEXT = {
  REQUESTED: ['APPROVED', 'REJECTED'],
  APPROVED: ['PICKUP_SCHEDULED'],
  PICKUP_SCHEDULED: ['PICKED_UP'],
  PICKED_UP: ['COMPLETED'],
};
export async function reviewRefund(id, status, pickupAt) {
  return atomic(async tx => {
    const refund = await tx.refund.findUnique({ where: { id }, include: { orderItem: { include: { order: true } } } });
    requireThat(refund, 404, 'Refund not found');
    requireThat((REFUND_NEXT[refund.status] || []).includes(status), 409, 'That is not a valid next step for this return');
    // A WALLET return credits the store wallet the moment it is approved (instant).
    // A BANK/UPI return is real money the admin pays out later (see payoutRefund),
    // and an EXCHANGE sends a replacement -- neither touches the wallet here.
    if (status === 'APPROVED' && refund.kind === 'RETURN' && refund.refundMethod === 'WALLET') {
      const item = refund.orderItem;
      const wallet = await tx.wallet.findUnique({ where: { userId: item.order.userId } });
      const amountPaise = item.quantity * item.unitPaise;
      requireThat(wallet && wallet.balancePaise + amountPaise <= MAX_MONEY, 409, 'Wallet balance limit reached');
      await tx.wallet.update({ where: { id: wallet.id }, data: { balancePaise: { increment: amountPaise } } });
      await tx.walletTransaction.create({ data: { walletId: wallet.id, amountPaise, kind: 'REFUND', reference: `refund:${id}` } });
    }
    // A bank/UPI return is only finished once the money has actually been sent,
    // so it cannot be marked completed from here -- the admin records the payout
    // (payoutRefund) instead, which sets COMPLETED with the reference.
    if (status === 'COMPLETED' && refund.kind === 'RETURN' && refund.refundMethod !== 'WALLET' && !refund.payoutRef) {
      requireThat(false, 400, 'Record the bank/UPI refund payment first (use "Pay refund")');
    }
    const data = { status };
    if (status === 'APPROVED' || status === 'REJECTED') data.reviewedAt = new Date();
    if (status === 'PICKUP_SCHEDULED') data.pickupAt = pickupAt ?? null;
    return tx.refund.update({ where: { id }, data });
  });
}
// Records a BANK/UPI refund payout and finishes the return. The real transfer
// goes through the payout gateway when one is configured; until then the admin
// pays by hand and passes the bank/UPI reference (UTR) they got.
export async function payoutRefund(id, manualRef) {
  // An order paid online is refunded through Razorpay, back to the card / UPI
  // / bank the customer paid with -- one click, no UTR to type. Done outside a
  // database transaction (a retried transaction must never refund twice): the
  // refund is claimed first, and released again if Razorpay says no.
  const pending = await db.refund.findUnique({ where: { id }, include: { orderItem: { include: { order: true } } } });
  const order = pending?.orderItem?.order;
  if (pending && !manualRef && order?.paymentMethod === 'RAZORPAY' && order.paymentId && gatewayConfigured()) {
    requireThat(pending.kind === 'RETURN' && pending.refundMethod !== 'WALLET', 400, 'This refund is not a bank/UPI payout');
    requireThat(!pending.payoutRef, 409, 'This refund has already been paid');
    requireThat(['PICKED_UP', 'COMPLETED'].includes(pending.status), 400, 'Collect the item back before paying the refund');
    const claimed = await db.refund.updateMany({ where: { id, payoutRef: null }, data: { payoutRef: 'processing' } });
    requireThat(claimed.count, 409, 'This refund is already being paid');
    const amountPaise = pending.orderItem.quantity * pending.orderItem.unitPaise;
    let refund;
    try {
      refund = await refundPayment(order.paymentId, amountPaise, `rf_${id}`, { refundId: id, orderId: order.id });
    } catch (e) {
      await db.refund.update({ where: { id }, data: { payoutRef: null } });
      throw e;
    }
    return db.refund.update({ where: { id }, data: { status: 'COMPLETED', payoutRef: refund.id, payoutAt: new Date() } });
  }
  return atomic(async tx => {
    const refund = await tx.refund.findUnique({ where: { id }, include: { orderItem: true } });
    requireThat(refund, 404, 'Refund not found');
    requireThat(refund.kind === 'RETURN' && refund.refundMethod !== 'WALLET', 400, 'This refund is not a bank/UPI payout');
    requireThat(!refund.payoutRef, 409, 'This refund has already been paid');
    requireThat(['PICKED_UP', 'COMPLETED'].includes(refund.status), 400, 'Collect the item back before paying the refund');
    const amountPaise = refund.orderItem.quantity * refund.orderItem.unitPaise;
    // Gateway seam: returns a reference when wired, else null so the admin's
    // own UTR is used.
    const gatewayRef = await sendRefundPayout(refund, amountPaise).catch(() => null);
    const payoutRef = gatewayRef || manualRef;
    requireThat(payoutRef, 400, 'Enter the bank/UPI reference (UTR) of the payment');
    return tx.refund.update({ where: { id }, data: { status: 'COMPLETED', payoutRef, payoutAt: new Date() } });
  });
}
export async function expireJobs(now = new Date()) {
  await atomic(async tx => {
    await tx.orderItem.updateMany({ where: { refundEligible: true, refundExpiresAt: { lte: now } }, data: { refundEligible: false } });
    await tx.order.updateMany({ where: { refundEligible: true, items: { none: { refundEligible: true } } }, data: { refundEligible: false } });
    // Release unpaid reservations. Serializable transactions prevent payment/expiry races.
    const stale = await tx.order.findMany({ where: { status: 'PENDING_PAYMENT', createdAt: { lt: new Date(now.getTime() - 30 * 60000) } }, include: { items: true } });
    for (const order of stale) {
      for (const item of order.items) await tx.product.update({ where: { id: item.productId }, data: { stock: { increment: item.quantity } } });
      // Give the coupon's redemption back too, or a limited coupon slowly
      // burns through on orders that were never paid for.
      if (order.couponCode) await tx.coupon.updateMany({ where: { code: order.couponCode, usedCount: { gt: 0 } }, data: { usedCount: { decrement: 1 } } });
      await tx.order.update({ where: { id: order.id }, data: { status: 'CANCELLED', cancelledAt: now, cancelledBy: 'SYSTEM', cancelReason: 'Payment was not completed in time' } });
    }
  });
}
