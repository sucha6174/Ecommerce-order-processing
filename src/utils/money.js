/**
 * Converts a decimal currency value (number or string) to integer cents.
 * Avoids floating-point rounding drift in order total calculations.
 */
export function toCents(amount) {
  const num = Number(amount);
  if (!Number.isFinite(num)) {
    throw new Error(`Invalid monetary amount: ${amount}`);
  }
  return Math.round(num * 100);
}

/**
 * Converts integer cents back to a fixed 2-decimal JS number.
 */
export function fromCents(cents) {
  return Number((cents / 100).toFixed(2));
}

/**
 * Calculates total in cents from items containing { price, quantity }.
 */
export function calculateTotalCents(items) {
  return items.reduce((sum, item) => sum + toCents(item.price) * item.quantity, 0);
}

/**
 * Formats a PostgreSQL DECIMAL/NUMERIC value to a JS number with 2 decimal places.
 */
export function toMoneyNumber(value) {
  return fromCents(toCents(value));
}
