// New-device seller sign-in when the code is texted by Firebase (no SMS
// gateway of our own). Against `ntsa_test`; no real SMS is sent here.
import 'dotenv/config';
const url = new URL(process.env.DATABASE_URL);
url.pathname = '/ntsa_test';
process.env.DATABASE_URL = url.toString();
process.env.NODE_ENV = 'test';
process.env.DEMO_MODE = 'false';
process.env.FIREBASE_PROJECT_ID ||= 'test-project';
process.env.FIREBASE_CLIENT_EMAIL ||= 'test@test-project.iam.gserviceaccount.com';
process.env.FIREBASE_WEB_API_KEY = 'test-web-key';
process.env.FIREBASE_WEB_APP_ID = '1:1:web:test';

import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';
import { app } from '../src/app.js';
import { db } from '../src/db.js';

test('a new device is sent to Firebase for the code, and a bad proof is refused', async t => {
  const seller = await db.seller.create({ data: {
    shopName: 'Firebase Test Shop', ownerName: 'Owner', username: `fb_seller_${randomBytes(4).toString('hex')}`, phone: '9876543210',
    passwordHash: await bcrypt.hash('Seller@123', 10),
  } });
  t.after(async () => { await db.seller.delete({ where: { id: seller.id } }); await db.$disconnect(); });
  const login = () => request(app).post('/api/auth/login').send({ role: 'SELLER', username: seller.username, password: 'Seller@123' });

  // First device is enrolled; the second gets the Firebase challenge.
  assert.equal((await login()).status, 200);
  const second = await login();
  assert.equal(second.status, 200);
  assert.equal(second.body.otpRequired, true);
  assert.equal(second.body.method, 'firebase');
  assert.equal(second.body.token, undefined);
  assert.equal(second.body.firebase.apiKey, 'test-web-key');
  assert.equal(second.body.firebase.authDomain, `${process.env.FIREBASE_PROJECT_ID}.firebaseapp.com`);
  assert.match(second.body.phoneHint, /3210$/);
  assert.ok(!JSON.stringify(second.body).includes('9876543210'), 'the full number is never sent to the browser');

  // A forged token gets no session.
  const forged = await request(app).post('/api/auth/login/otp/firebase').send({ challengeId: second.body.challengeId, idToken: 'not-a-real-firebase-id-token' });
  assert.equal(forged.status, 400);
  assert.equal(forged.body.token, undefined);
});
