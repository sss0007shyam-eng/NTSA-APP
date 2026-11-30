// What a shopper has done on NTSA, and whether it looks like abuse: ordering
// and sending most of it back, refusing COD parcels at the door, returns that
// NTSA rejected (the item came back used, damaged or swapped), cancelling
// most orders, or one phone number behind several accounts.
//
// The admin's Users page gets the whole picture. A seller's Buyers page gets
// only the lines from its own shop, plus the overall risk level, never what
// the customer bought from other shops.
import { Prisma } from '@prisma/client';
import { db } from '../db.js';

// Counted per piece (quantity), so a line of 3 returned counts as 3 returned.
// PENDING_PAYMENT orders never went through and are left out everywhere.
// `sellerId` limits the counts to that shop's lines.
export async function buyerStats({ userIds = null, sellerId = null } = {}) {
  const forUsers = userIds ? Prisma.sql`AND o."userId" IN (${Prisma.join(userIds)})` : Prisma.empty;
  const forSeller = sellerId ? Prisma.sql`AND i."sellerId" = ${sellerId}` : Prisma.empty;
  const rows = await db.$queryRaw`
    WITH lines AS (
      SELECT o."userId" AS uid, o.id AS oid, o.status, o."cancelledBy", o."createdAt", o."totalPaise",
             i.quantity, i."unitPaise", r.kind AS rkind, r.status AS rstatus
      FROM orders o
      JOIN order_items i ON i."orderId" = o.id
      LEFT JOIN refunds r ON r."orderItemId" = i.id
      WHERE o."userId" IS NOT NULL AND o.status != 'PENDING_PAYMENT' ${forUsers} ${forSeller}
    ),
    rto AS (
      SELECT o."userId" AS uid, COUNT(DISTINCT o.id)::int AS n
      FROM orders o JOIN shipment_events e ON e."orderId" = o.id
      WHERE o."userId" IS NOT NULL AND e.status IN ('RTO_INITIATED', 'RTO_DELIVERED') ${forUsers}
        ${sellerId ? Prisma.sql`AND EXISTS (SELECT 1 FROM order_items i WHERE i."orderId" = o.id AND i."sellerId" = ${sellerId})` : Prisma.empty}
      GROUP BY 1
    )
    SELECT l.uid AS "userId",
      COUNT(DISTINCT l.oid)::int AS "ordersPlaced",
      COUNT(DISTINCT l.oid) FILTER (WHERE l.status = 'CANCELLED')::int AS "ordersCancelled",
      COUNT(DISTINCT l.oid) FILTER (WHERE l.status = 'CANCELLED' AND l."cancelledBy" = 'CUSTOMER')::int AS "cancelledByCustomer",
      COUNT(DISTINCT l.oid) FILTER (WHERE l.status = 'DELIVERED')::int AS "ordersDelivered",
      COALESCE(SUM(l.quantity), 0)::int AS "itemsOrdered",
      COALESCE(SUM(l.quantity) FILTER (WHERE l.status = 'DELIVERED'), 0)::int AS "itemsDelivered",
      COALESCE(SUM(l.quantity) FILTER (WHERE l.status IN ('PLACED', 'PACKED', 'SHIPPED', 'OUT_FOR_DELIVERY')), 0)::int AS "itemsOnTheWay",
      COALESCE(SUM(l.quantity) FILTER (WHERE l.status = 'CANCELLED'), 0)::int AS "itemsCancelled",
      COALESCE(SUM(l.quantity) FILTER (WHERE l.rkind = 'RETURN' AND l.rstatus != 'REJECTED'), 0)::int AS "itemsReturned",
      COALESCE(SUM(l.quantity) FILTER (WHERE l.rkind = 'EXCHANGE' AND l.rstatus != 'REJECTED'), 0)::int AS "itemsExchanged",
      COUNT(*) FILTER (WHERE l.rstatus = 'REJECTED')::int AS "rejectedClaims",
      COUNT(*) FILTER (WHERE l.rstatus IN ('REQUESTED', 'APPROVED', 'PICKUP_SCHEDULED', 'PICKED_UP'))::int AS "openReturns",
      COALESCE(SUM(l.quantity * l."unitPaise") FILTER (WHERE l.status = 'DELIVERED' AND (l.rkind IS NULL OR l.rkind = 'EXCHANGE' OR l.rstatus = 'REJECTED')), 0)::bigint AS "keptPaise",
      COALESCE(SUM(l.quantity * l."unitPaise") FILTER (WHERE l.status != 'CANCELLED'), 0)::bigint AS "spentPaise",
      MIN(l."createdAt") AS "firstOrderAt",
      MAX(l."createdAt") AS "lastOrderAt",
      COALESCE(MAX(rto.n), 0)::int AS "refusedDeliveries"
    FROM lines l LEFT JOIN rto ON rto.uid = l.uid
    GROUP BY l.uid`;
  return new Map(rows.map(r => [r.userId, { ...r, keptPaise: Number(r.keptPaise), spentPaise: Number(r.spentPaise) }]));
}

// How many other live accounts share a phone number with each user (their
// sign-in number or any saved delivery address). Family members ordering for
// each other also show up here, so it only ever raises the level to medium.
export async function sharedPhones(userIds = null) {
  const forUsers = userIds ? Prisma.sql`WHERE a.uid IN (${Prisma.join(userIds)})` : Prisma.empty;
  const rows = await db.$queryRaw`
    WITH phones AS (
      SELECT a."userId" AS uid, right(regexp_replace(a.phone, '\\D', '', 'g'), 10) AS p
      FROM addresses a JOIN users u ON u.id = a."userId" WHERE u."deletedAt" IS NULL
      UNION
      SELECT u.id, right(regexp_replace(u.phone, '\\D', '', 'g'), 10) FROM users u
      WHERE u.phone IS NOT NULL AND u."deletedAt" IS NULL
    )
    SELECT a.uid AS "userId", COUNT(DISTINCT b.uid)::int AS n
    FROM phones a JOIN phones b ON a.p = b.p AND a.uid <> b.uid
    ${forUsers} ${userIds ? Prisma.sql`AND` : Prisma.sql`WHERE`} length(a.p) = 10
    GROUP BY a.uid`;
  return new Map(rows.map(r => [r.userId, r.n]));
}

const EMPTY = { ordersPlaced: 0, ordersCancelled: 0, cancelledByCustomer: 0, ordersDelivered: 0, itemsOrdered: 0, itemsDelivered: 0, itemsOnTheWay: 0, itemsCancelled: 0, itemsReturned: 0, itemsExchanged: 0, rejectedClaims: 0, openReturns: 0, keptPaise: 0, spentPaise: 0, firstOrderAt: null, lastOrderAt: null, refusedDeliveries: 0 };
export const emptyStats = () => ({ ...EMPTY });

const pct = (a, b) => b > 0 ? Math.round(a / b * 100) : 0;

// The warning signs, worst first, and the overall level: HIGH if any sign is
// serious, MEDIUM if any is worth watching, NEW before anything was
// delivered, LOW otherwise. Each sign says plainly what happened.
export function riskOf(s, sharedPhoneAccounts = 0) {
  const flags = [];
  const back = s.itemsReturned + s.itemsExchanged;
  const returnRate = pct(back, s.itemsDelivered);
  if (back >= 3 && returnRate >= 50) flags.push({ code: 'HIGH_RETURNS', level: 'HIGH', text: `Sent back ${back} of ${s.itemsDelivered} delivered items (${returnRate}%)` });
  else if (back >= 2 && returnRate >= 30) flags.push({ code: 'HIGH_RETURNS', level: 'MEDIUM', text: `Sent back ${back} of ${s.itemsDelivered} delivered items (${returnRate}%)` });
  if (s.rejectedClaims >= 2) flags.push({ code: 'REJECTED_CLAIMS', level: 'HIGH', text: `${s.rejectedClaims} return requests rejected after checking the item` });
  else if (s.rejectedClaims === 1) flags.push({ code: 'REJECTED_CLAIMS', level: 'MEDIUM', text: '1 return request rejected after checking the item' });
  if (s.refusedDeliveries >= 2) flags.push({ code: 'REFUSED', level: 'HIGH', text: `${s.refusedDeliveries} parcels refused or not collected (came back to NTSA)` });
  else if (s.refusedDeliveries === 1) flags.push({ code: 'REFUSED', level: 'MEDIUM', text: '1 parcel refused or not collected (came back to NTSA)' });
  const cancelRate = pct(s.cancelledByCustomer, s.ordersPlaced);
  if (s.cancelledByCustomer >= 3 && cancelRate >= 50) flags.push({ code: 'CANCELS', level: 'MEDIUM', text: `Cancelled ${s.cancelledByCustomer} of ${s.ordersPlaced} orders` });
  if (sharedPhoneAccounts > 0) flags.push({ code: 'SHARED_PHONE', level: 'MEDIUM', text: `Phone number also used by ${sharedPhoneAccounts} other account${sharedPhoneAccounts > 1 ? 's' : ''}` });
  flags.sort((a, b) => (a.level === 'HIGH' ? 0 : 1) - (b.level === 'HIGH' ? 0 : 1));
  const level = flags.some(f => f.level === 'HIGH') ? 'HIGH' : flags.length ? 'MEDIUM' : s.itemsDelivered ? 'LOW' : 'NEW';
  return { level, flags, returnRate, cancelRate };
}

// Every shopper for the admin's Users page, newest first.
export async function adminBuyerList() {
  const users = await db.user.findMany({
    where: { deletedAt: null },
    select: { id: true, name: true, phone: true, email: true, photoUrl: true, blocked: true, createdAt: true, addresses: { select: { name: true, city: true, state: true }, take: 1 } },
    orderBy: { createdAt: 'desc' }, take: 1000,
  });
  const [stats, shared] = await Promise.all([buyerStats(), sharedPhones()]);
  return users.map(({ addresses, ...u }) => {
    const s = stats.get(u.id) || emptyStats();
    const risk = riskOf(s, shared.get(u.id) || 0);
    // No name set in the app yet: the name on their delivery address.
    return { ...u, name: u.name || addresses[0]?.name || '', city: addresses[0] ? `${addresses[0].city}, ${addresses[0].state}` : null, ...s,
      // Kept for anything still reading the old Customers page fields.
      orderCount: s.ordersPlaced - s.ordersCancelled, totalSpentPaise: s.spentPaise,
      risk: risk.level, flags: risk.flags, returnRate: risk.returnRate };
  });
}

const itemSelect = {
  id: true, productId: true, name: true, quantity: true, unitPaise: true, size: true, color: true, grade: true, packedAt: true, refundExpiresAt: true,
  product: { select: { images: true, seller: { select: { id: true, shopName: true } } } },
  refund: { select: { id: true, kind: true, status: true, reason: true, exchangeNote: true, refundMethod: true, createdAt: true, reviewedAt: true, pickupAt: true } },
};
const orderSelect = {
  id: true, status: true, totalPaise: true, deliveryPaise: true, discountPaise: true, couponCode: true, paymentMethod: true, address: true,
  createdAt: true, deliveredAt: true, cancelledAt: true, cancelledBy: true, cancelReason: true, courierName: true, trackingNumber: true,
  events: { where: { status: { in: ['RTO_INITIATED', 'RTO_DELIVERED', 'DELIVERY_FAILED'] } }, select: { status: true, title: true, occurredAt: true }, orderBy: { occurredAt: 'asc' } },
  items: { select: itemSelect },
};
// One line as both pages show it: what, which shop, and what became of it.
const lineView = (order, i) => ({
  id: i.id, orderId: order.id, productId: i.productId, name: i.name, quantity: i.quantity, unitPaise: i.unitPaise, size: i.size, color: i.color, grade: i.grade,
  image: i.product.images[0] ?? null, shopName: i.product.seller?.shopName ?? 'NTSA', sellerId: i.product.seller?.id ?? null,
  orderStatus: order.status, placedAt: order.createdAt, deliveredAt: order.deliveredAt, cancelledAt: order.cancelledAt, cancelledBy: order.cancelledBy,
  refund: i.refund, refused: order.events.some(e => e.status.startsWith('RTO')),
  outcome: i.refund && i.refund.status !== 'REJECTED' ? (i.refund.kind === 'EXCHANGE' ? 'EXCHANGED' : 'RETURNED')
    : order.status === 'CANCELLED' ? 'CANCELLED' : order.status === 'DELIVERED' ? 'KEPT' : 'ON_THE_WAY',
});

// The full profile for the admin: who they are, where they ship, every order
// and item, returns, reviews, support tickets and wallet.
export async function adminBuyerProfile(id) {
  const user = await db.user.findUnique({
    where: { id },
    select: {
      id: true, name: true, phone: true, email: true, photoUrl: true, blocked: true, createdAt: true, deletedAt: true,
      addresses: { select: { id: true, name: true, phone: true, line1: true, city: true, state: true, postalCode: true } },
      wallet: { select: { balancePaise: true, transactions: { select: { id: true, amountPaise: true, kind: true, reference: true, createdAt: true }, orderBy: { createdAt: 'desc' }, take: 50 } } },
      orders: { where: { status: { not: 'PENDING_PAYMENT' } }, select: orderSelect, orderBy: { createdAt: 'desc' }, take: 300 },
      reviews: { select: { id: true, rating: true, comment: true, images: true, createdAt: true, product: { select: { id: true, name: true, images: true } } }, orderBy: { createdAt: 'desc' }, take: 100 },
      tickets: { select: { id: true, kind: true, subject: true, status: true, orderId: true, rating: true, createdAt: true, updatedAt: true }, orderBy: { createdAt: 'desc' }, take: 100 },
      _count: { select: { wishlist: true, cart: true } },
    },
  });
  if (!user) return null;
  const [stats, shared] = await Promise.all([buyerStats({ userIds: [id] }), sharedPhones([id])]);
  const s = stats.get(id) || emptyStats();
  const sharedCount = shared.get(id) || 0;
  // The other accounts behind the same phone, so the admin can open them.
  const phones = [...new Set([user.phone, ...user.addresses.map(a => a.phone)].filter(Boolean).map(p => p.replace(/\D/g, '').slice(-10)).filter(p => p.length === 10))];
  const linkedAccounts = sharedCount && phones.length ? await db.$queryRaw`
    SELECT DISTINCT u.id, u.name, u.phone, u.blocked, u."createdAt" FROM users u
    LEFT JOIN addresses a ON a."userId" = u.id
    WHERE u.id <> ${id} AND u."deletedAt" IS NULL
      AND (right(regexp_replace(COALESCE(u.phone, ''), '\\D', '', 'g'), 10) IN (${Prisma.join(phones)})
        OR right(regexp_replace(COALESCE(a.phone, ''), '\\D', '', 'g'), 10) IN (${Prisma.join(phones)}))
    LIMIT 20` : [];
  const { orders, _count, ...profile } = user;
  return {
    ...profile, name: profile.name || profile.addresses[0]?.name || orders[0]?.address?.name || '', wishlistCount: _count.wishlist, cartCount: _count.cart,
    stats: s, risk: riskOf(s, sharedCount), linkedAccounts,
    orders: orders.map(o => ({ id: o.id, status: o.status, totalPaise: o.totalPaise, deliveryPaise: o.deliveryPaise, discountPaise: o.discountPaise, couponCode: o.couponCode,
      paymentMethod: o.paymentMethod, createdAt: o.createdAt, deliveredAt: o.deliveredAt, cancelledAt: o.cancelledAt, cancelledBy: o.cancelledBy, cancelReason: o.cancelReason,
      courierName: o.courierName, trackingNumber: o.trackingNumber, problems: o.events,
      address: o.address ? { name: o.address.name, phone: o.address.phone, city: o.address.city, state: o.address.state, postalCode: o.address.postalCode } : null,
      itemCount: o.items.reduce((n, i) => n + i.quantity, 0) })),
    items: orders.flatMap(o => o.items.map(i => lineView(o, i))),
  };
}

// A seller's buyers: only people who bought from this shop, counted only on
// this shop's lines. Like the seller's orders page, a buyer is shown by the
// name and area on the parcel, never the phone number or street.
export async function sellerBuyerList(sellerId) {
  const stats = await buyerStats({ sellerId });
  const ids = [...stats.keys()];
  if (!ids.length) return [];
  const [overall, shared, latest] = await Promise.all([
    buyerStats({ userIds: ids }), sharedPhones(ids),
    db.$queryRaw`SELECT DISTINCT ON (o."userId") o."userId", o.address->>'name' AS name, o.address->>'city' AS city, o.address->>'state' AS state, o.address->>'postalCode' AS "postalCode"
      FROM orders o JOIN order_items i ON i."orderId" = o.id
      WHERE i."sellerId" = ${sellerId} AND o."userId" IN (${Prisma.join(ids)}) AND o.status != 'PENDING_PAYMENT'
      ORDER BY o."userId", o."createdAt" DESC`,
  ]);
  const where = new Map(latest.map(r => [r.userId, r]));
  return ids.map(id => {
    const s = stats.get(id), at = where.get(id) || {};
    const mine = riskOf({ ...s, refusedDeliveries: s.refusedDeliveries });
    return { id, name: at.name || 'Customer', city: at.city || null, state: at.state || null, postalCode: at.postalCode || null, ...s,
      returnRate: mine.returnRate, shopFlags: mine.flags,
      // Across all of NTSA: only the level, not what they bought elsewhere.
      ntsaRisk: riskOf(overall.get(id) || emptyStats(), shared.get(id) || 0).level };
  }).sort((a, b) => new Date(b.lastOrderAt) - new Date(a.lastOrderAt));
}

// One buyer's lines from this shop only.
export async function sellerBuyerProfile(sellerId, userId) {
  const orders = await db.order.findMany({
    where: { userId, status: { not: 'PENDING_PAYMENT' }, items: { some: { sellerId } } },
    select: { ...orderSelect, items: { where: { sellerId }, select: itemSelect } },
    orderBy: { createdAt: 'desc' }, take: 300,
  });
  if (!orders.length) return null;
  const [stats, overall, shared] = await Promise.all([buyerStats({ userIds: [userId], sellerId }), buyerStats({ userIds: [userId] }), sharedPhones([userId])]);
  const s = stats.get(userId) || emptyStats();
  const mine = riskOf(s);
  const a = orders[0].address || {};
  return {
    id: userId, name: a.name || 'Customer', city: a.city || null, state: a.state || null, postalCode: a.postalCode || null,
    stats: s, returnRate: mine.returnRate, shopFlags: mine.flags,
    ntsaRisk: riskOf(overall.get(userId) || emptyStats(), shared.get(userId) || 0).level,
    orders: orders.map(o => ({ id: o.id, status: o.status, createdAt: o.createdAt, deliveredAt: o.deliveredAt, cancelledAt: o.cancelledAt, cancelledBy: o.cancelledBy, cancelReason: o.cancelReason, paymentMethod: o.paymentMethod,
      city: o.address?.city || null, refused: o.events.some(e => e.status.startsWith('RTO')), itemCount: o.items.reduce((n, i) => n + i.quantity, 0),
      totalPaise: o.items.reduce((n, i) => n + i.quantity * i.unitPaise, 0) })),
    items: orders.flatMap(o => o.items.map(i => lineView(o, i))),
  };
}
