// Subcategories (Shoes > Men / Women / Kids), over HTTP against `ntsa_test`.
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

test('subcategories: created under a main category, listed after it, browsed with it', async t => {
  const admin = await db.admin.create({ data: { email: `subcat-${randomBytes(4).toString('hex')}@ntsa.local`, passwordHash: 'x', role: 'ADMIN', name: 'Subcategory Test' } });
  const auth = { Authorization: `Bearer ${tokenFor('ADMIN', admin)}` };
  const tag = randomBytes(3).toString('hex');
  const made = [];
  t.after(async () => {
    await db.product.deleteMany({ where: { categoryId: { in: made } } });
    for (const id of made.reverse()) await db.category.delete({ where: { id } }).catch(() => {});
    await db.admin.delete({ where: { id: admin.id } });
    await db.$disconnect();
  });
  const post = body => request(app).post('/api/admin/categories').set(auth).send(body);

  const shoes = await post({ name: `Shoes ${tag}` });
  assert.equal(shoes.status, 201); made.push(shoes.body.id);
  const men = await post({ name: 'Men', parentId: shoes.body.id });
  assert.equal(men.status, 201); made.push(men.body.id);
  const women = await post({ name: 'Women', parentId: shoes.body.id, sortOrder: 0 });
  assert.equal(women.status, 201); made.push(women.body.id);

  // Same name twice in one category: refused. Same name in another: fine.
  assert.equal((await post({ name: 'men', parentId: shoes.body.id })).status, 409);
  const bags = await post({ name: `Bags ${tag}` }); made.push(bags.body.id);
  const bagsMen = await post({ name: 'Men', parentId: bags.body.id });
  assert.equal(bagsMen.status, 201); made.push(bagsMen.body.id);
  // Duplicate main category, and a third level, are both refused.
  assert.equal((await post({ name: `shoes ${tag}` })).status, 409);
  assert.equal((await post({ name: 'Sneakers', parentId: men.body.id })).status, 400);
  // A main category with subcategories cannot be moved under another one.
  const move = await request(app).put(`/api/admin/categories/${shoes.body.id}`).set(auth).send({ name: `Shoes ${tag}`, parentId: bags.body.id });
  assert.equal(move.status, 400);

  // Listing: main category first, its subcategories right after, with a path.
  const list = (await request(app).get('/api/categories')).body;
  const i = list.findIndex(c => c.id === shoes.body.id);
  assert.deepEqual(list.slice(i, i + 3).map(c => c.path), [`Shoes ${tag}`, `Shoes ${tag} › Men`, `Shoes ${tag} › Women`]);

  // Browsing the main category includes the subcategories' products.
  const base = { description: 'x', pricePaise: 10000, wholesalePaise: 8000, stock: 5, images: [], audience: 'RETAIL', refundWindowHours: 24 };
  await db.product.create({ data: { ...base, name: `Runner ${tag}`, categoryId: men.body.id } });
  await db.product.create({ data: { ...base, name: `Heel ${tag}`, categoryId: women.body.id } });
  const all = (await request(app).get(`/api/products?categoryId=${shoes.body.id}`)).body.map(p => p.name).sort();
  assert.deepEqual(all, [`Heel ${tag}`, `Runner ${tag}`]);
  const onlyMen = (await request(app).get(`/api/products?categoryId=${men.body.id}`)).body.map(p => p.name);
  assert.deepEqual(onlyMen, [`Runner ${tag}`]);

  // A main category with subcategories cannot be deleted.
  const del = await request(app).delete(`/api/admin/categories/${shoes.body.id}`).set(auth);
  assert.equal(del.status, 409);
  assert.match(del.body.error, /subcategor/);
});
