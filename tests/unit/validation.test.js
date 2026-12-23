import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  parsePositiveInt,
  validateCreateOrderBody,
  validateIdempotencyKey,
} from '../../src/middleware/validate.js';
import { ValidationError } from '../../src/utils/errors.js';

describe('validation middleware helpers', () => {
  it('accepts strictly positive integer IDs', () => {
    assert.equal(parsePositiveInt(1, 'id'), 1);
    assert.equal(parsePositiveInt('42', 'id'), 42);
  });

  it('rejects non-positive, decimal, and non-numeric IDs', () => {
    for (const invalid of [0, -1, 1.5, 'abc', '', null, undefined, true, '12abc']) {
      assert.throws(() => parsePositiveInt(invalid, 'id'), ValidationError);
    }
  });

  it('aggregates duplicate productIds and sorts ascending for deadlock prevention', () => {
    const result = validateCreateOrderBody({
      userId: 1,
      items: [
        { productId: 5, quantity: 1 },
        { productId: 2, quantity: 3 },
        { productId: 5, quantity: 2 },
      ],
    });

    assert.deepEqual(result, {
      userId: 1,
      items: [
        { productId: 2, quantity: 3 },
        { productId: 5, quantity: 3 },
      ],
    });
  });

  it('rejects invalid order payloads', () => {
    assert.throws(() => validateCreateOrderBody(null), ValidationError);
    assert.throws(() => validateCreateOrderBody([]), ValidationError);
    assert.throws(() => validateCreateOrderBody({ userId: 1, items: [] }), ValidationError);
    assert.throws(
      () => validateCreateOrderBody({ userId: 1, items: [{ productId: 1, quantity: 0 }] }),
      ValidationError
    );
    assert.throws(
      () => validateCreateOrderBody({ userId: 1, items: [{ productId: -2, quantity: 1 }] }),
      ValidationError
    );
  });

  it('validates optional idempotency key header', () => {
    assert.equal(validateIdempotencyKey(undefined), null);
    assert.equal(validateIdempotencyKey(''), null);
    assert.equal(validateIdempotencyKey('  req-123  '), 'req-123');
    assert.throws(() => validateIdempotencyKey('x'.repeat(256)), ValidationError);
  });
});
