// "Connect to Razorpay" and the Razorpay refund, without calling Razorpay:
// what has to be true before anything is sent. Against `ntsa_test`.
import 'dotenv/config';
const url = new URL(process.env.DATABASE_URL);
url.pathname = '/ntsa_test';
process.env.DATABASE_URL = url.toString();
process.env.NODE_ENV = 'test';

import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { randomBytes } from 'node:crypto';
import { app } from '../src/app.js';
import { db } from '../src/db.js';
import { tokenFor } from '../src/services/auth.js';
import { gatewayConfigured } from '../src/services/payments.js';

test('connecting a seller to Razorpay needs keys, then the full KYC', async t => {
  const tag = randomBytes(4).toString('hex');
  const admin = await db.admin.create({ data: { email: `rzp-${tag}@ntsa.local`, passwordHash: 'x', role: 'ADMIN', name: 'Razorpay Test' } });
  const seller = await db.seller.create({ data: { shopName: 'Route Test Shop', ownerName: 'Owner', username: `rzp_${tag}`, phone: '9876543210', passwordHash: 'x' } });
  t.after(async () => { await db.seller.delete({ where: { id: seller.id } }); await db.admin.delete({ where: { id: admin.id } }); await db.$disconnect(); });
  const auth = { Authorization: `Bearer ${tokenFor('ADMIN', admin)}` };
  const saved = { ...process.env };
  t.after(() => { process.env.RAZORPAY_KEY_ID = saved.RAZORPAY_KEY_ID; process.env.RAZORPAY_KEY_SECRET = saved.RAZORPAY_KEY_SECRET; });

  // Live keys are accepted as configured, not just test keys.
  process.env.RAZORPAY_KEY_ID = 'rzp_live_abc'; process.env.RAZORPAY_KEY_SECRET = 'secret';
  assert.equal(gatewayConfigured(), true);
  process.env.RAZORPAY_KEY_ID = 'abc';
  assert.equal(gatewayConfigured(), false);
  const noKeys = await request(app).post(`/api/admin/payouts/sellers/${seller.id}/razorpay-connect`).set(auth);
  assert.equal(noKeys.status, 503);
  assert.match(noKeys.body.error, /Razorpay keys/);

  // With keys, an older seller with no KYC is told exactly what is missing.
  process.env.RAZORPAY_KEY_ID = 'rzp_test_abc';
  const missing = await request(app).post(`/api/admin/payouts/sellers/${seller.id}/razorpay-connect`).set(auth);
  assert.equal(missing.status, 400);
  assert.match(missing.body.error, /email.*bankAccount/);
  assert.equal((await db.seller.findUnique({ where: { id: seller.id } })).razorpayAccountId, null);

  // Nothing to refresh before connecting.
  const refresh = await request(app).post(`/api/admin/payouts/sellers/${seller.id}/razorpay-refresh`).set(auth);
  assert.equal(refresh.status, 400);
});
