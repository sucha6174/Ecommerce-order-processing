import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateTotalCents,
  fromCents,
  toCents,
  toMoneyNumber,
} from '../../src/utils/money.js';

describe('money utilities', () => {
  it('converts decimals to integer cents without floating-point drift', () => {
    assert.equal(toCents(19.99), 1999);
    assert.equal(toCents('129.99'), 12999);
    assert.equal(toCents(0.1), 10);
    assert.equal(fromCents(10 + 20), 0.3);
  });

  it('calculates order totals accurately', () => {
    const cents = calculateTotalCents([
      { price: '129.99', quantity: 3 },
      { price: 59.5, quantity: 2 },
    ]);
    assert.equal(cents, 38997 + 11900);
    assert.equal(fromCents(cents), 508.97);
  });

  it('parses PostgreSQL numeric strings to JS numbers', () => {
    assert.equal(toMoneyNumber('249.00'), 249);
    assert.equal(toMoneyNumber('39.95'), 39.95);
    assert.equal(typeof toMoneyNumber('39.95'), 'number');
  });

  it('throws on invalid monetary values', () => {
    assert.throws(() => toCents('not-a-number'));
    assert.throws(() => toCents(Number.NaN));
  });
});
