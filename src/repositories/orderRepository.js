import { query } from '../config/database.js';

export const orderRepository = {
  /**
   * Inserts a new order row within an active transaction.
   */
  async create(client, { userId, status, totalAmount, idempotencyKey = null }) {
    const { rows } = await client.query(
      `INSERT INTO orders (user_id, status, total_amount, idempotency_key)
       VALUES ($1, $2, $3, $4)
       RETURNING id, user_id, status, total_amount, idempotency_key, created_at`,
      [userId, status, totalAmount, idempotencyKey]
    );
    return rows[0];
  },

  /**
   * Inserts an order_items row within an active transaction.
   */
  async createItem(client, { orderId, productId, quantity, price }) {
    const { rows } = await client.query(
      `INSERT INTO order_items (order_id, product_id, quantity, price)
       VALUES ($1, $2, $3, $4)
       RETURNING id, order_id, product_id, quantity, price`,
      [orderId, productId, quantity, price]
    );
    return rows[0];
  },

  /**
   * Looks up an existing order by idempotency key.
   */
  async findByIdempotencyKey(idempotencyKey, client = null) {
    const executor = client ? client.query.bind(client) : query;
    const { rows } = await executor(
      `SELECT id, user_id, status, total_amount, idempotency_key, created_at
       FROM orders
       WHERE idempotency_key = $1`,
      [idempotencyKey]
    );
    return rows[0] || null;
  },

  /**
   * Locks an order row for update inside a transaction (serializes concurrent cancellations).
   */
  async lockById(client, orderId) {
    const { rows } = await client.query(
      `SELECT id, user_id, status, total_amount, created_at
       FROM orders
       WHERE id = $1
       FOR UPDATE`,
      [orderId]
    );
    return rows[0] || null;
  },

  /**
   * Fetches line items for an order sorted by product_id ASC (deterministic lock ordering).
   */
  async findItemsByOrderId(client, orderId) {
    const executor = client ? client.query.bind(client) : query;
    const { rows } = await executor(
      `SELECT id, order_id, product_id, quantity, price
       FROM order_items
       WHERE order_id = $1
       ORDER BY product_id ASC`,
      [orderId]
    );
    return rows;
  },

  /**
   * Updates an order's status inside an active transaction.
   */
  async updateStatus(client, orderId, status) {
    const { rows } = await client.query(
      `UPDATE orders
       SET status = $1,
           updated_at = NOW()
       WHERE id = $2
       RETURNING id, status, updated_at`,
      [status, orderId]
    );
    return rows[0] || null;
  },

  /**
   * Retrieves a single order with its user and items via a single SQL join (no N+1).
   */
  async findDetailsById(orderId) {
    const { rows } = await query(
      `SELECT
         o.id AS order_id,
         o.status AS order_status,
         o.total_amount,
         o.created_at AS order_created_at,
         u.id AS user_id,
         u.email AS user_email,
         oi.product_id,
         p.name AS product_name,
         oi.quantity,
         oi.price AS item_price
       FROM orders o
       INNER JOIN users u ON u.id = o.user_id
       LEFT JOIN order_items oi ON oi.order_id = o.id
       LEFT JOIN products p ON p.id = oi.product_id
       WHERE o.id = $1
       ORDER BY oi.product_id ASC`,
      [orderId]
    );
    return rows;
  },

  /**
   * Lists orders with optional filters using two batched queries (no N+1).
   */
  async findAll({ userId = null, status = null } = {}) {
    const conditions = [];
    const params = [];

    if (userId !== null) {
      params.push(userId);
      conditions.push(`o.user_id = $${params.length}`);
    }
    if (status !== null) {
      params.push(status);
      conditions.push(`o.status = $${params.length}`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const { rows: orders } = await query(
      `SELECT
         o.id AS order_id,
         o.status AS order_status,
         o.total_amount,
         o.created_at AS order_created_at,
         u.id AS user_id,
         u.email AS user_email
       FROM orders o
       INNER JOIN users u ON u.id = o.user_id
       ${whereClause}
       ORDER BY o.id DESC`,
      params
    );

    if (orders.length === 0) {
      return [];
    }

    const orderIds = orders.map((row) => row.order_id);
    const { rows: items } = await query(
      `SELECT
         oi.order_id,
         oi.product_id,
         p.name AS product_name,
         oi.quantity,
         oi.price AS item_price
       FROM order_items oi
       INNER JOIN products p ON p.id = oi.product_id
       WHERE oi.order_id = ANY($1::int[])
       ORDER BY oi.order_id ASC, oi.product_id ASC`,
      [orderIds]
    );

    return { orders, items };
  },
};
