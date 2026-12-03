// New sellers must come with GST, PAN, business address and bank details.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sellerCreateSchema, sellerApproveSchema, sellerUpdateSchema } from '../src/lib/validation.js';

const kyc = {
  email: 'shop@example.com', gstNumber: '08abcde1234f1z5', panNumber: 'abcde1234f', businessType: 'proprietorship',
  address: '12 Main Bazaar', city: 'Jaipur', state: 'Rajasthan', pincode: '302001',
  bankHolder: 'Sharma Traders', bankAccount: '123456789012', bankIfsc: 'sbin0001234', upiId: '',
};
const create = { shopName: 'Sharma Traders', ownerName: 'R Sharma', phone: '+919876543210', commissionPercent: 10, username: 'sharma', password: 'longpassword', ...kyc };

test('a complete new seller is accepted and normalised', () => {
  const v = sellerCreateSchema.parse(create);
  assert.equal(v.gstNumber, '08ABCDE1234F1Z5');
  assert.equal(v.panNumber, 'ABCDE1234F');
  assert.equal(v.bankIfsc, 'SBIN0001234');
  assert.equal(v.upiId, null);
});

test('GST, PAN, address and bank details are all required', () => {
  for (const key of ['email', 'gstNumber', 'panNumber', 'businessType', 'address', 'city', 'state', 'pincode', 'bankHolder', 'bankAccount', 'bankIfsc']) {
    const { [key]: _, ...missing } = create;
    assert.throws(() => sellerCreateSchema.parse(missing), undefined, key);
  }
});

test('the PAN has to be the one inside the GST number', () => {
  assert.throws(() => sellerCreateSchema.parse({ ...create, panNumber: 'ZZZZZ9999Z' }), /PAN does not match/);
});

test('bad account number, IFSC or PIN code are rejected', () => {
  assert.throws(() => sellerCreateSchema.parse({ ...create, bankAccount: '12345' }));
  assert.throws(() => sellerCreateSchema.parse({ ...create, bankIfsc: 'SBIN1234567' }));
  assert.throws(() => sellerCreateSchema.parse({ ...create, pincode: '02001' }));
});

test('approving an application needs the same details', () => {
  assert.ok(sellerApproveSchema.parse({ username: 'sharma', password: 'longpassword', ...kyc }));
  assert.throws(() => sellerApproveSchema.parse({ username: 'sharma', password: 'longpassword' }));
});

test('an edit can change one field at a time', () => {
  assert.deepEqual(sellerUpdateSchema.parse({ city: 'Ajmer' }), { city: 'Ajmer' });
  assert.throws(() => sellerUpdateSchema.parse({ gstNumber: '08ABCDE1234F1Z5', panNumber: 'ZZZZZ9999Z' }), /PAN does not match/);
});
