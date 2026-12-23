import { query } from '../config/database.js';

export const productRepository = {
  /**
   * Returns all products ordered by ID.
   */
  async findAll() {
    const { rows } = await query(
      'SELECT id, name, price, stock FROM products ORDER BY id ASC'
    );
    return rows;
  },

  /**
   * Returns a single product by ID.
   */
  async findById(productId) {
    const { rows } = await query(
      'SELECT id, name, price, stock FROM products WHERE id = $1',
      [productId]
    );
    return rows[0] || null;
  },

  /**
   * Acquires row-level FOR UPDATE locks on products in deterministic ascending ID order.
   * Ordering prevents deadlocks across concurrent multi-item transactions.
   */
  async lockByIds(client, productIds) {
    const sortedIds = [...new Set(productIds)].sort((a, b) => a - b);
    const { rows } = await client.query(
      `SELECT id, name, price, stock, version
       FROM products
       WHERE id = ANY($1::int[])
       ORDER BY id ASC
       FOR UPDATE`,
      [sortedIds]
    );
    return rows;
  },

  /**
   * Atomically decrements product stock inside an active transaction.
   * Enforces stock >= quantity in SQL AND backs it up with DB CHECK (stock >= 0).
   */
  async decrementStock(client, productId, quantity) {
    const { rows } = await client.query(
      `UPDATE products
       SET stock = stock - $1,
           version = version + 1,
           updated_at = NOW()
       WHERE id = $2 AND stock >= $1
       RETURNING id, stock, version`,
      [quantity, productId]
    );
    return rows[0] || null;
  },

  /**
   * Restores product stock inside an active cancellation transaction.
   */
  async incrementStock(client, productId, quantity) {
    const { rows } = await client.query(
      `UPDATE products
       SET stock = stock + $1,
           version = version + 1,
           updated_at = NOW()
       WHERE id = $2
       RETURNING id, stock, version`,
      [quantity, productId]
    );
    return rows[0] || null;
  },
};
