// Unit tests for the refurbished-brands matcher: which product names and
// brands count as one of the admin's "always refurbished" brands.
import test from 'node:test';
import assert from 'node:assert/strict';
import { matchBrand, isRefurbishedBrand } from '../src/lib/refurbished.js';

const brands = ['Panasonic', 'Sony', 'LG Electronics'];

test('a brand is found anywhere in the name, in any case', () => {
  assert.equal(matchBrand('Sony WH-1000XM4', brands), 'Sony');
  assert.equal(matchBrand('SONY tv 43 inch', brands), 'Sony');
  assert.equal(matchBrand('Refurbished sony', brands), 'Sony');
  assert.equal(matchBrand('Microwave (Panasonic)', brands), 'Panasonic');
  assert.equal(matchBrand('Sony-Bravia 55', brands), 'Sony');
});

test('a brand inside a longer word does not count', () => {
  assert.equal(matchBrand('Sonyx speaker', brands), null);
  assert.equal(matchBrand('MySony case', brands), null);
  assert.equal(matchBrand('Sony2 cable', brands), null);
  assert.equal(matchBrand('Plain kettle', brands), null);
});

test('multi-word brands match as a whole, with any spacing', () => {
  assert.equal(matchBrand('LG Electronics washing machine', brands), 'LG Electronics');
  assert.equal(matchBrand('lg   electronics fridge', brands), 'LG Electronics');
  assert.equal(matchBrand('LG fridge', brands), null);
});

test('regex characters in a brand are taken literally', () => {
  assert.equal(matchBrand('C++ Audio headphones', ['C++ Audio']), 'C++ Audio');
  assert.equal(matchBrand('A.B speakers', ['A.B']), 'A.B');
  assert.equal(matchBrand('AxB speakers', ['A.B']), null);
});

test('the first matching brand on the list is returned', () => {
  assert.equal(matchBrand('Sony and Panasonic bundle', brands), 'Panasonic');
});

test('empty input and empty lists match nothing', () => {
  assert.equal(matchBrand('', brands), null);
  assert.equal(matchBrand(null, brands), null);
  assert.equal(matchBrand('Sony TV', []), null);
  assert.equal(matchBrand('Sony TV', ['', '  ']), null);
});

test('a product counts by its brand field or, failing that, its name', () => {
  assert.equal(isRefurbishedBrand({ brand: 'sony', name: 'Headphones' }, brands), true);
  assert.equal(isRefurbishedBrand({ brand: 'Sony India', name: 'Headphones' }, brands), true);
  assert.equal(isRefurbishedBrand({ brand: 'Boat', name: 'Sony TV' }, brands), true);
  assert.equal(isRefurbishedBrand({ brand: '', name: 'Sony TV' }, brands), true);
  assert.equal(isRefurbishedBrand({ brand: 'Boat', name: 'Rockerz 450' }, brands), false);
});
