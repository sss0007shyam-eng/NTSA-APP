// What a seller is paid for what they sell, and every rupee that comes off it
// on the way. All of it is the admin's to set, at three levels, each one
// overriding the one above it for any charge it names:
//
//   store default (Settings.payoutTerms)
//     -> the seller (Seller.commissionPercent + Seller.payoutTerms)
//       -> one product (Product.payoutTerms)
//
// The selling price is GST-inclusive. NTSA collects the GST and files it, so
// the GST inside the price comes off the seller's payout, as does NTSA's
// commission (on the selling price), the GST NTSA charges on that commission,
// a per-piece delivery charge and fixed fee, and TCS/TDS if the admin turns
// them on (both on the price before GST, the way the tax rules define them).
//
// Pure functions only, so the panel, the seller's own page and the order
// snapshot all agree to the paisa. The admin panel carries a copy of
// breakdown() for its live preview (Frontend/web/src/pages/seller-payouts.jsx).
import { moneyReturned } from './rules.js';

export const DEFAULT_TERMS = Object.freeze({ commissionPercent: 10, gstPercent: 18, commissionGstPercent: 18, deliveryPaise: 0, fixedFeePaise: 0, tcsPercent: 0, tdsPercent: 0 });
export const TERM_KEYS = Object.keys(DEFAULT_TERMS);
// Commission is the one charge with its own column on the seller, so a store
// default for it would never be used -- the store level sets everything else.
export const STORE_TERM_KEYS = TERM_KEYS.filter(k => k !== 'commissionPercent');

const usable = (terms, keys = TERM_KEYS) => {
  if (!terms || typeof terms !== 'object') return {};
  return Object.fromEntries(keys.filter(k => typeof terms[k] === 'number' && Number.isFinite(terms[k]) && terms[k] >= 0).map(k => [k, terms[k]]));
};

/// The charges that apply to one product, and where each came from
/// ('DEFAULT' | 'STORE' | 'SELLER' | 'PRODUCT') so the panel can say so.
export function resolveTerms(storeTerms, seller, productTerms) {
  const terms = { ...DEFAULT_TERMS }, source = Object.fromEntries(TERM_KEYS.map(k => [k, 'DEFAULT']));
  const layer = (values, name) => { for (const [k, v] of Object.entries(values)) { terms[k] = v; source[k] = name; } };
  layer(usable(storeTerms, STORE_TERM_KEYS), 'STORE');
  layer(usable(seller?.payoutTerms, STORE_TERM_KEYS), 'SELLER');
  if (seller && typeof seller.commissionPercent === 'number') layer({ commissionPercent: seller.commissionPercent }, 'SELLER');
  layer(usable(productTerms), 'PRODUCT');
  return { terms, source };
}

/// Every deduction on `quantity` pieces sold at `unitPaise` each, in paise.
/// payoutPaise can go below zero if the charges are set higher than the
/// price -- the panel flags that rather than hiding it.
export function breakdown(unitPaise, quantity, terms) {
  const t = { ...DEFAULT_TERMS, ...usable(terms) };
  const grossPaise = unitPaise * quantity;
  const gstPaise = Math.round(grossPaise * t.gstPercent / (100 + t.gstPercent));
  const taxablePaise = grossPaise - gstPaise;
  const commissionPaise = Math.round(grossPaise * t.commissionPercent / 100);
  const commissionGstPaise = Math.round(commissionPaise * t.commissionGstPercent / 100);
  const deliveryPaise = Math.round(t.deliveryPaise) * quantity;
  const fixedFeePaise = Math.round(t.fixedFeePaise) * quantity;
  const tcsPaise = Math.round(taxablePaise * t.tcsPercent / 100);
  const tdsPaise = Math.round(taxablePaise * t.tdsPercent / 100);
  const deductionsPaise = gstPaise + commissionPaise + commissionGstPaise + deliveryPaise + fixedFeePaise + tcsPaise + tdsPaise;
  return { grossPaise, gstPaise, taxablePaise, commissionPaise, commissionGstPaise, deliveryPaise, fixedFeePaise, tcsPaise, tdsPaise, deductionsPaise, payoutPaise: grossPaise - deductionsPaise };
}

/// The frozen record kept on an order line: the terms in force when it was
/// placed and the money they came to.
export function snapshot(unitPaise, quantity, terms) {
  const money = breakdown(unitPaise, quantity, terms);
  return { payout: { terms: { ...DEFAULT_TERMS, ...usable(terms) }, ...money }, sellerPayoutPaise: money.payoutPaise };
}

/// A line placed before payouts existed has no snapshot; it is settled the
/// old way, commission only, so nothing already earned changes.
export function linePayout(item, commissionPercent) {
  if (item.payout && typeof item.payout === 'object') return item.payout;
  return breakdown(item.unitPaise, item.quantity, { commissionPercent, gstPercent: 0, commissionGstPercent: 0 });
}

// Where an order line's money stands for the seller.
//   ON_THE_WAY    not delivered yet
//   RETURN_WINDOW delivered, the customer can still send it back
//   RETURN_OPEN   the customer asked to return it; waiting on the admin
//   DUE           safe to pay the seller now
//   PAID          paid
//   RETURNED      money went back to the customer -- nothing to pay
//   CANCELLED     the order was called off -- nothing to pay
export function payoutState(item, order, now = new Date()) {
  if (order.status === 'CANCELLED') return 'CANCELLED';
  if (moneyReturned(item)) return 'RETURNED';
  if (item.paidOutAt) return 'PAID';
  if (order.status !== 'DELIVERED') return 'ON_THE_WAY';
  if (item.refund?.status === 'REQUESTED') return 'RETURN_OPEN';
  if (!item.refund && item.refundEligible && item.refundExpiresAt && new Date(item.refundExpiresAt) > now) return 'RETURN_WINDOW';
  return 'DUE';
}
