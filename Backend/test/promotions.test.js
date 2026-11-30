// Unit tests for paid promotions: rates, price, on-screen seconds and when a
// sponsored banner is live.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_RATES, storeRates, ratesFor, quote, secondsFor, isLive, promotionWindow, todayInIndia } from '../src/lib/promotions.js';

test('unset rates fall back to the defaults', () => {
  const r = ratesFor(null, null);
  assert.equal(r.photoPerDayPaise, 50000);
  assert.equal(r.videoPerDayPaise, 100000);
  assert.equal(r.defaultSeconds, 4);
  assert.deepEqual(r.tiers, DEFAULT_RATES.tiers.map(t => ({ ...t })));
});

test('a product override beats the store rate, per kind', () => {
  const r = ratesFor({ photoPerDayPaise: 60000, videoPerDayPaise: 120000 }, { photoPerDayPaise: 250000 });
  assert.equal(r.photoPerDayPaise, 250000);
  assert.equal(r.videoPerDayPaise, 120000);
});

test('bad values are ignored and tiers are sorted highest first', () => {
  const r = storeRates({ photoPerDayPaise: -5, defaultSeconds: 99, tiers: [{ minPerDayPaise: 100, seconds: 2 }, { minPerDayPaise: 900, seconds: 6 }, { minPerDayPaise: 50, seconds: 0 }] });
  assert.equal(r.photoPerDayPaise, 50000);
  assert.equal(r.defaultSeconds, 4);
  assert.deepEqual(r.tiers, [{ minPerDayPaise: 900, seconds: 6 }, { minPerDayPaise: 100, seconds: 2 }]);
});

test('seconds come from the first tier the per-day price reaches', () => {
  const r = ratesFor(null, null);
  assert.equal(secondsFor(250000, r), 5);
  assert.equal(secondsFor(200000, r), 5);
  assert.equal(secondsFor(150000, r), 2);
  assert.equal(secondsFor(50000, r), 1);
  assert.equal(secondsFor(10000, r), 1); // under the lowest tier: the lowest tier's time
  assert.equal(secondsFor(10000, { tiers: [] }), 4);
});

test('quote multiplies the per-day rate by the days', () => {
  const r = ratesFor(null, { videoPerDayPaise: 200000 });
  assert.deepEqual(quote('PHOTO', 3, r), { perDayPaise: 50000, totalPaise: 150000, displaySeconds: 1 });
  assert.deepEqual(quote('VIDEO', 7, r), { perDayPaise: 200000, totalPaise: 1400000, displaySeconds: 5 });
  assert.throws(() => quote('GIF', 1, r));
  assert.throws(() => quote('PHOTO', 0, r));
  assert.throws(() => quote('PHOTO', 91, r));
});

test('a promotion is live only when approved, unpaused and inside its window', () => {
  const p = { status: 'APPROVED', paused: false, startsAt: new Date('2026-12-01T00:00:00Z'), endsAt: new Date('2026-12-04T00:00:00Z') };
  assert.equal(isLive(p, new Date('2026-12-01T00:00:00Z')), true);
  assert.equal(isLive(p, new Date('2026-12-03T23:59:59Z')), true);
  assert.equal(isLive(p, new Date('2026-12-04T00:00:00Z')), false);
  assert.equal(isLive(p, new Date('2026-11-30T23:59:59Z')), false);
  assert.equal(isLive({ ...p, paused: true }, new Date('2026-12-02T00:00:00Z')), false);
  assert.equal(isLive({ ...p, status: 'PAID' }, new Date('2026-12-02T00:00:00Z')), false);
});

test('the window runs from midnight India time for the given days', () => {
  const { startsAt, endsAt } = promotionWindow('2026-12-30', 3);
  assert.equal(startsAt.toISOString(), '2026-12-29T18:30:00.000Z');
  assert.equal(endsAt.toISOString(), '2027-01-01T18:30:00.000Z');
  assert.throws(() => promotionWindow('2026-02-30', 1));
  assert.throws(() => promotionWindow('soon', 1));
});

test('today in India rolls over at 18:30 UTC', () => {
  assert.equal(todayInIndia(new Date('2026-11-30T18:29:00Z')), '2026-11-30');
  assert.equal(todayInIndia(new Date('2026-11-30T18:30:00Z')), '2026-12-01');
});
