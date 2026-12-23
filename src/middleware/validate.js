import { ValidationError } from '../utils/errors.js';

/**
 * Parses and validates a strictly positive integer ID from path params or body fields.
 */
export function parsePositiveInt(value, fieldName) {
  if (typeof value === 'boolean' || value === null || value === undefined || value === '') {
    throw new ValidationError(`${fieldName} must be a positive integer`);
  }

  const str = String(value).trim();
  if (!/^\d+$/.test(str)) {
    throw new ValidationError(`${fieldName} must be a positive integer`);
  }

  const parsed = Number(str);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new ValidationError(`${fieldName} must be a positive integer`);
  }

  return parsed;
}

/**
 * Validates and normalizes the POST /api/orders payload.
 * Aggregates duplicate productId entries and sorts ascending by productId
 * to establish a deterministic lock acquisition order (deadlock prevention).
 */
export function validateCreateOrderBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ValidationError('Request body must be a JSON object');
  }

  const userId = parsePositiveInt(body.userId, 'userId');

  if (!Array.isArray(body.items) || body.items.length === 0) {
    throw new ValidationError('items must be a non-empty array');
  }

  if (body.items.length > 100) {
    throw new ValidationError('An order cannot contain more than 100 line items');
  }

  const aggregated = new Map();

  body.items.forEach((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new ValidationError(`items[${index}] must be an object`);
    }

    const productId = parsePositiveInt(item.productId, `items[${index}].productId`);
    const quantity = parsePositiveInt(item.quantity, `items[${index}].quantity`);

    const current = aggregated.get(productId) || 0;
    const next = current + quantity;
    if (!Number.isSafeInteger(next)) {
      throw new ValidationError(`Total quantity for product ${productId} overflows safe integer range`);
    }
    aggregated.set(productId, next);
  });

  const normalizedItems = Array.from(aggregated.entries())
    .sort(([a], [b]) => a - b)
    .map(([productId, quantity]) => ({ productId, quantity }));

  return {
    userId,
    items: normalizedItems,
  };
}

/**
 * Validates optional Idempotency-Key header.
 */
export function validateIdempotencyKey(headerValue) {
  if (headerValue === undefined || headerValue === null || headerValue === '') {
    return null;
  }
  const key = String(headerValue).trim();
  if (key.length > 255) {
    throw new ValidationError('Idempotency-Key header must not exceed 255 characters');
  }
  return key;
}
