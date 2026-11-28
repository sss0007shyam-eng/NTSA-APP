// Seller payouts: the money has to come out right to the paisa, and each
// level (store -> seller -> product) has to override only what it names.
import test from 'node:test';
import assert from 'node:assert/strict';
import { breakdown, resolveTerms, snapshot, linePayout, payoutState, DEFAULT_TERMS } from '../src/lib/payout.js';

test('a ₹1,180 piece at 18% GST, 10% commission, 18% GST on commission', () => {
  const b = breakdown(118000, 1, { gstPercent: 18, commissionPercent: 10, commissionGstPercent: 18 });
  assert.equal(b.grossPaise, 118000);
  assert.equal(b.gstPaise, 18000);          // the GST inside 1,180 is 180
  assert.equal(b.taxablePaise, 100000);
  assert.equal(b.commissionPaise, 11800);   // 10% of the selling price
  assert.equal(b.commissionGstPaise, 2124); // 18% of 118
  assert.equal(b.payoutPaise, 118000 - 18000 - 11800 - 2124);
  assert.equal(b.deductionsPaise + b.payoutPaise, b.grossPaise);
});

test('per-piece delivery and fees multiply by quantity; TCS/TDS are on the pre-GST price', () => {
  const b = breakdown(118000, 3, { gstPercent: 18, commissionPercent: 0, commissionGstPercent: 0, deliveryPaise: 5000, fixedFeePaise: 1000, tcsPercent: 0.5, tdsPercent: 0.1 });
  assert.equal(b.deliveryPaise, 15000);
  assert.equal(b.fixedFeePaise, 3000);
  assert.equal(b.tcsPaise, 1500);  // 0.5% of 3,000
  assert.equal(b.tdsPaise, 300);   // 0.1% of 3,000
  assert.equal(b.payoutPaise, 354000 - 54000 - 15000 - 3000 - 1500 - 300);
});

test('zero GST leaves the whole price taxable', () => {
  const b = breakdown(50000, 1, { gstPercent: 0, commissionPercent: 5, commissionGstPercent: 0 });
  assert.equal(b.gstPaise, 0);
  assert.equal(b.payoutPaise, 47500);
});

test('charges above the price go negative instead of being hidden', () => {
  assert.ok(breakdown(1000, 1, { gstPercent: 0, commissionPercent: 0, commissionGstPercent: 0, deliveryPaise: 5000 }).payoutPaise < 0);
});

test('product beats seller beats store beats default, one charge at a time', () => {
  const { terms, source } = resolveTerms({ gstPercent: 12, deliveryPaise: 4000 }, { commissionPercent: 8, payoutTerms: { deliveryPaise: 2500 } }, { gstPercent: 5 });
  assert.equal(terms.gstPercent, 5);          assert.equal(source.gstPercent, 'PRODUCT');
  assert.equal(terms.deliveryPaise, 2500);    assert.equal(source.deliveryPaise, 'SELLER');
  assert.equal(terms.commissionPercent, 8);   assert.equal(source.commissionPercent, 'SELLER');
  assert.equal(terms.commissionGstPercent, DEFAULT_TERMS.commissionGstPercent); assert.equal(source.commissionGstPercent, 'DEFAULT');
});

test('a store default for commission is ignored -- the seller column decides it', () => {
  assert.equal(resolveTerms({ commissionPercent: 50 }, { commissionPercent: 7 }, null).terms.commissionPercent, 7);
  assert.equal(resolveTerms(null, { commissionPercent: 7 }, { commissionPercent: 3 }).terms.commissionPercent, 3);
});

test('junk in the stored terms falls back rather than breaking the maths', () => {
  const { terms } = resolveTerms({ gstPercent: 'abc', deliveryPaise: -5 }, null, { tcsPercent: NaN });
  assert.equal(terms.gstPercent, DEFAULT_TERMS.gstPercent);
  assert.equal(terms.deliveryPaise, 0);
  assert.equal(terms.tcsPercent, 0);
});

test('the order snapshot keeps the terms and the money together', () => {
  const s = snapshot(118000, 2, { gstPercent: 18, commissionPercent: 10 });
  assert.equal(s.payout.terms.commissionPercent, 10);
  assert.equal(s.sellerPayoutPaise, s.payout.payoutPaise);
  // Read back later, the snapshot is used as-is even if rates have changed.
  assert.equal(linePayout({ payout: s.payout, unitPaise: 118000, quantity: 2 }, 99).payoutPaise, s.sellerPayoutPaise);
});

test('a line from before payouts existed settles the old way: commission only', () => {
  const b = linePayout({ payout: null, unitPaise: 100000, quantity: 1 }, 10);
  assert.equal(b.gstPaise, 0);
  assert.equal(b.payoutPaise, 90000);
});

test('payout states follow the order and the return window', () => {
  const now = new Date('2026-11-28T12:00:00Z');
  const later = new Date('2026-11-29T12:00:00Z'), earlier = new Date('2026-11-27T12:00:00Z');
  const delivered = { status: 'DELIVERED' };
  assert.equal(payoutState({}, { status: 'SHIPPED' }, now), 'ON_THE_WAY');
  assert.equal(payoutState({}, { status: 'CANCELLED' }, now), 'CANCELLED');
  assert.equal(payoutState({ refundEligible: true, refundExpiresAt: later }, delivered, now), 'RETURN_WINDOW');
  assert.equal(payoutState({ refundEligible: false, refundExpiresAt: earlier }, delivered, now), 'DUE');
  assert.equal(payoutState({ refund: { kind: 'RETURN', status: 'REQUESTED' } }, delivered, now), 'RETURN_OPEN');
  assert.equal(payoutState({ refund: { kind: 'RETURN', status: 'APPROVED' } }, delivered, now), 'RETURNED');
  assert.equal(payoutState({ refund: { kind: 'RETURN', status: 'REJECTED' } }, delivered, now), 'DUE');
  assert.equal(payoutState({ refund: { kind: 'EXCHANGE', status: 'COMPLETED' } }, delivered, now), 'DUE');
  assert.equal(payoutState({ paidOutAt: earlier }, delivered, now), 'PAID');
});
