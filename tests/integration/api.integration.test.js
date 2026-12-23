import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { pool, closePool } from '../../src/config/database.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const submissionPath = path.resolve(__dirname, '../../submission.json');

describe('E-commerce Order Processing API (PostgreSQL integration)', () => {
  let app;
  let submission;
  const createdOrderIds = [];
  let initialInStock;

  before(async () => {
    app = createApp();
    submission = JSON.parse(await fs.readFile(submissionPath, 'utf8'));

    const res = await pool.query('SELECT stock FROM products WHERE id = $1', [
      submission.testProducts.inStockProductId,
    ]);
    assert.equal(res.rowCount, 1, 'Seeded in-stock product must exist');
    initialInStock = res.rows[0].stock;
  });

  after(async () => {
    // Clean up orders created during tests and restore seeded stock
    if (createdOrderIds.length > 0) {
      await pool.query('DELETE FROM orders WHERE id = ANY($1::int[])', [createdOrderIds]);
    }
    await pool.query('UPDATE products SET stock = $1 WHERE id = $2', [
      initialInStock,
      submission.testProducts.inStockProductId,
    ]);
    await pool.query('UPDATE products SET stock = 0 WHERE id = $1', [
      submission.testProducts.outOfStockProductId,
    ]);
    await closePool();
  });

  it('GET /health verifies live PostgreSQL connectivity', async () => {
    const res = await request(app).get('/health');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { status: 'ok', db: 'healthy' });
  });

  it('GET /api/products returns seeded catalog including a zero-stock product', async () => {
    const res = await request(app).get('/api/products');
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body));
    assert.ok(res.body.length >= 5);

    const outOfStock = res.body.find(
      (p) => p.id === submission.testProducts.outOfStockProductId
    );
    assert.ok(outOfStock, 'submission.json outOfStockProductId must be present');
    assert.equal(outOfStock.stock, 0);

    for (const product of res.body) {
      assert.equal(typeof product.name, 'string');
      assert.equal(typeof product.price, 'number');
      assert.equal(typeof product.stock, 'number');
    }
  });

  it('POST /api/orders atomically creates order, items, payment, and decrements stock', async () => {
    const productId = submission.testProducts.inStockProductId;
    const beforeStockRes = await pool.query('SELECT price, stock FROM products WHERE id = $1', [
      productId,
    ]);
    const beforeStock = beforeStockRes.rows[0].stock;
    const unitPrice = Number(beforeStockRes.rows[0].price);

    const res = await request(app)
      .post('/api/orders')
      .send({
        userId: submission.testUser.id,
        items: [{ productId, quantity: 2 }],
      });

    assert.equal(res.status, 201);
    assert.equal(res.body.status, 'processing');
    assert.equal(res.body.totalAmount, Number((unitPrice * 2).toFixed(2)));
    assert.ok(Number.isInteger(res.body.orderId));
    createdOrderIds.push(res.body.orderId);

    const afterStockRes = await pool.query('SELECT stock FROM products WHERE id = $1', [productId]);
    assert.equal(afterStockRes.rows[0].stock, beforeStock - 2);

    const itemRes = await pool.query(
      'SELECT product_id, quantity FROM order_items WHERE order_id = $1',
      [res.body.orderId]
    );
    assert.equal(itemRes.rowCount, 1);
    assert.equal(itemRes.rows[0].quantity, 2);

    const paymentRes = await pool.query(
      'SELECT amount, status FROM payments WHERE order_id = $1',
      [res.body.orderId]
    );
    assert.equal(paymentRes.rowCount, 1);
    assert.equal(paymentRes.rows[0].status, 'succeeded');
    assert.equal(Number(paymentRes.rows[0].amount), res.body.totalAmount);
  });

  it('GET /api/orders/:orderId returns nested order, user, and item details', async () => {
    const orderId = createdOrderIds[0];
    const res = await request(app).get(`/api/orders/${orderId}`);

    assert.equal(res.status, 200);
    assert.equal(res.body.orderId, orderId);
    assert.equal(res.body.status, 'processing');
    assert.equal(typeof res.body.totalAmount, 'number');
    assert.ok(!Number.isNaN(Date.parse(res.body.createdAt)));
    assert.deepEqual(res.body.user, {
      id: submission.testUser.id,
      email: submission.testUser.email,
    });
    assert.equal(res.body.items.length, 1);
    assert.equal(res.body.items[0].productId, submission.testProducts.inStockProductId);
    assert.equal(typeof res.body.items[0].productName, 'string');
    assert.equal(typeof res.body.items[0].price, 'number');
    assert.equal(res.body.items[0].quantity, 2);
  });

  it('PUT /api/orders/:orderId/cancel restores stock once and is idempotent on repeat calls', async () => {
    const orderId = createdOrderIds[0];
    const productId = submission.testProducts.inStockProductId;

    const firstCancel = await request(app).put(`/api/orders/${orderId}/cancel`);
    assert.equal(firstCancel.status, 200);
    assert.deepEqual(firstCancel.body, { orderId, status: 'cancelled' });

    const afterFirstStock = await pool.query('SELECT stock FROM products WHERE id = $1', [
      productId,
    ]);
    assert.equal(afterFirstStock.rows[0].stock, initialInStock);

    // Second cancel must return 200 OK without inflating stock
    const secondCancel = await request(app).put(`/api/orders/${orderId}/cancel`);
    assert.equal(secondCancel.status, 200);
    assert.deepEqual(secondCancel.body, { orderId, status: 'cancelled' });

    const afterSecondStock = await pool.query('SELECT stock FROM products WHERE id = $1', [
      productId,
    ]);
    assert.equal(afterSecondStock.rows[0].stock, initialInStock);
  });

  it('POST /api/orders rolls back completely for out-of-stock product', async () => {
    const countsBefore = await pool.query(`
      SELECT
        (SELECT COUNT(*)::int FROM orders) AS orders_count,
        (SELECT COUNT(*)::int FROM order_items) AS items_count,
        (SELECT COUNT(*)::int FROM payments) AS payments_count
    `);

    const res = await request(app)
      .post('/api/orders')
      .send({
        userId: submission.testUser.id,
        items: [{ productId: submission.testProducts.outOfStockProductId, quantity: 1 }],
      });

    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'INSUFFICIENT_STOCK');

    const countsAfter = await pool.query(`
      SELECT
        (SELECT COUNT(*)::int FROM orders) AS orders_count,
        (SELECT COUNT(*)::int FROM order_items) AS items_count,
        (SELECT COUNT(*)::int FROM payments) AS payments_count
    `);

    assert.deepEqual(countsAfter.rows[0], countsBefore.rows[0]);

    const stockRes = await pool.query('SELECT stock FROM products WHERE id = $1', [
      submission.testProducts.outOfStockProductId,
    ]);
    assert.equal(stockRes.rows[0].stock, 0);
  });

  it('POST /api/orders rolls back entire multi-item order when one item lacks stock', async () => {
    const stockBefore = (
      await pool.query('SELECT stock FROM products WHERE id = $1', [
        submission.testProducts.inStockProductId,
      ])
    ).rows[0].stock;

    const countsBefore = (
      await pool.query('SELECT COUNT(*)::int AS c FROM orders')
    ).rows[0].c;

    const res = await request(app)
      .post('/api/orders')
      .send({
        userId: submission.testUser.id,
        items: [
          { productId: submission.testProducts.inStockProductId, quantity: 1 },
          { productId: submission.testProducts.outOfStockProductId, quantity: 1 },
        ],
      });

    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'INSUFFICIENT_STOCK');

    const stockAfter = (
      await pool.query('SELECT stock FROM products WHERE id = $1', [
        submission.testProducts.inStockProductId,
      ])
    ).rows[0].stock;
    assert.equal(stockAfter, stockBefore);

    const countsAfter = (
      await pool.query('SELECT COUNT(*)::int AS c FROM orders')
    ).rows[0].c;
    assert.equal(countsAfter, countsBefore);
  });

  it('POST /api/orders rolls back all DB writes on simulated payment failure', async () => {
    const productId = submission.testProducts.inStockProductId;
    const stockBefore = (
      await pool.query('SELECT stock FROM products WHERE id = $1', [productId])
    ).rows[0].stock;
    const countsBefore = (
      await pool.query(`
        SELECT
          (SELECT COUNT(*)::int FROM orders) AS orders_count,
          (SELECT COUNT(*)::int FROM order_items) AS items_count,
          (SELECT COUNT(*)::int FROM payments) AS payments_count
      `)
    ).rows[0];

    const res = await request(app)
      .post('/api/orders')
      .set('x-simulate-payment-failure', 'true')
      .send({
        userId: submission.testUser.id,
        items: [{ productId, quantity: 1 }],
      });

    assert.equal(res.status, 402);
    assert.equal(res.body.error, 'PAYMENT_FAILED');

    const stockAfter = (
      await pool.query('SELECT stock FROM products WHERE id = $1', [productId])
    ).rows[0].stock;
    assert.equal(stockAfter, stockBefore);

    const countsAfter = (
      await pool.query(`
        SELECT
          (SELECT COUNT(*)::int FROM orders) AS orders_count,
          (SELECT COUNT(*)::int FROM order_items) AS items_count,
          (SELECT COUNT(*)::int FROM payments) AS payments_count
      `)
    ).rows[0];
    assert.deepEqual(countsAfter, countsBefore);
  });

  it('POST /api/orders honors Idempotency-Key for safe retries', async () => {
    const productId = submission.testProducts.inStockProductId;
    const key = `test-idem-${Date.now()}`;
    const stockBefore = (
      await pool.query('SELECT stock FROM products WHERE id = $1', [productId])
    ).rows[0].stock;

    const first = await request(app)
      .post('/api/orders')
      .set('Idempotency-Key', key)
      .send({
        userId: submission.testUser.id,
        items: [{ productId, quantity: 1 }],
      });
    assert.equal(first.status, 201);
    createdOrderIds.push(first.body.orderId);

    const retry = await request(app)
      .post('/api/orders')
      .set('Idempotency-Key', key)
      .send({
        userId: submission.testUser.id,
        items: [{ productId, quantity: 1 }],
      });
    assert.equal(retry.status, 200);
    assert.equal(retry.body.orderId, first.body.orderId);

    const stockAfter = (
      await pool.query('SELECT stock FROM products WHERE id = $1', [productId])
    ).rows[0].stock;
    assert.equal(stockAfter, stockBefore - 1);
  });

  it('enforces PostgreSQL CHECK (stock >= 0) constraint directly at DB level', async () => {
    await assert.rejects(
      () =>
        pool.query('UPDATE products SET stock = -1 WHERE id = $1', [
          submission.testProducts.outOfStockProductId,
        ]),
      (err) => err.code === '23514'
    );
  });

  it('returns proper 400 and 404 responses for invalid or missing resources', async () => {
    const invalidOrder = await request(app).get('/api/orders/not-a-number');
    assert.equal(invalidOrder.status, 400);

    const missingOrder = await request(app).get('/api/orders/999999');
    assert.equal(missingOrder.status, 404);

    const missingCancel = await request(app).put('/api/orders/999999/cancel');
    assert.equal(missingCancel.status, 404);

    const badJson = await request(app)
      .post('/api/orders')
      .set('Content-Type', 'application/json')
      .send('{invalid json');
    assert.equal(badJson.status, 400);
  });

  it('rejects Idempotency-Key reuse when order items differ for the same user', async () => {
    const productId = submission.testProducts.inStockProductId;
    const key = `test-idem-mismatch-${Date.now()}`;

    const first = await request(app)
      .post('/api/orders')
      .set('Idempotency-Key', key)
      .send({
        userId: submission.testUser.id,
        items: [{ productId, quantity: 1 }],
      });
    assert.equal(first.status, 201);
    createdOrderIds.push(first.body.orderId);

    const mismatch = await request(app)
      .post('/api/orders')
      .set('Idempotency-Key', key)
      .send({
        userId: submission.testUser.id,
        items: [{ productId, quantity: 2 }],
      });
    assert.equal(mismatch.status, 409);
    assert.equal(mismatch.body.error, 'CONFLICT');
  });

  it('aggregates duplicate productId entries into one order_items row', async () => {
    const productId = submission.testProducts.inStockProductId;
    const res = await request(app)
      .post('/api/orders')
      .send({
        userId: submission.testUser.id,
        items: [
          { productId, quantity: 1 },
          { productId, quantity: 2 },
        ],
      });
    assert.equal(res.status, 201);
    createdOrderIds.push(res.body.orderId);

    const items = await pool.query(
      'SELECT product_id, quantity FROM order_items WHERE order_id = $1',
      [res.body.orderId]
    );
    assert.equal(items.rowCount, 1);
    assert.equal(items.rows[0].quantity, 3);
  });

  it('rolls back order when payment exceeds PAYMENT_FAIL_THRESHOLD', async () => {
    const temp = await pool.query(
      `INSERT INTO products (name, price, stock)
       VALUES ($1, $2, $3)
       RETURNING id`,
      ['High Value Test Item', 15000.0, 2]
    );
    const highValueId = temp.rows[0].id;
    try {
      const countsBefore = (
        await pool.query(`
          SELECT
            (SELECT COUNT(*)::int FROM orders) AS orders_count,
            (SELECT COUNT(*)::int FROM order_items) AS items_count,
            (SELECT COUNT(*)::int FROM payments) AS payments_count
        `)
      ).rows[0];

      const res = await request(app)
        .post('/api/orders')
        .send({
          userId: submission.testUser.id,
          items: [{ productId: highValueId, quantity: 1 }],
        });
      assert.equal(res.status, 402);
      assert.equal(res.body.error, 'PAYMENT_FAILED');

      const stockAfter = (
        await pool.query('SELECT stock FROM products WHERE id = $1', [highValueId])
      ).rows[0].stock;
      assert.equal(stockAfter, 2);

      const countsAfter = (
        await pool.query(`
          SELECT
            (SELECT COUNT(*)::int FROM orders) AS orders_count,
            (SELECT COUNT(*)::int FROM order_items) AS items_count,
            (SELECT COUNT(*)::int FROM payments) AS payments_count
        `)
      ).rows[0];
      assert.deepEqual(countsAfter, countsBefore);
    } finally {
      await pool.query('DELETE FROM products WHERE id = $1', [highValueId]);
    }
  });

  it('GET /api/orders supports filtering and rejects invalid status filters', async () => {
    const filtered = await request(app).get(
      `/api/orders?userId=${submission.testUser.id}&status=cancelled`
    );
    assert.equal(filtered.status, 200);
    assert.ok(Array.isArray(filtered.body));
    for (const order of filtered.body) {
      assert.equal(order.user.id, submission.testUser.id);
      assert.equal(order.status, 'cancelled');
    }

    const badStatus = await request(app).get('/api/orders?status=shipped');
    assert.equal(badStatus.status, 400);
  });

  it('enforces foreign-key, unique, and check constraints on orders and order_items', async () => {
    // Foreign key violation (non-existent user)
    await assert.rejects(
      () =>
        pool.query(
          `INSERT INTO orders (user_id, status, total_amount)
           VALUES (999999, 'pending', 10.00)`
        ),
      (err) => err.code === '23503'
    );

    // Invalid status check violation
    await assert.rejects(
      () =>
        pool.query(
          `INSERT INTO orders (user_id, status, total_amount)
           VALUES ($1, 'invalid_status', 10.00)`,
          [submission.testUser.id]
        ),
      (err) => err.code === '23514'
    );

    // Invalid quantity check violation
    const orderId = createdOrderIds[0];
    await assert.rejects(
      () =>
        pool.query(
          `INSERT INTO order_items (order_id, product_id, quantity, price)
           VALUES ($1, $2, 0, 10.00)`,
          [orderId, submission.testProducts.inStockProductId]
        ),
      (err) => err.code === '23514'
    );

    // Duplicate (order_id, product_id) unique violation
    await assert.rejects(
      () =>
        pool.query(
          `INSERT INTO order_items (order_id, product_id, quantity, price)
           VALUES ($1, $2, 1, 10.00)`,
          [orderId, submission.testProducts.inStockProductId]
        ),
      (err) => err.code === '23505'
    );
  });

  it('sanitizes unsafe x-correlation-id headers and rejects oversized payloads', async () => {
    const res = await request(app)
      .get('/health')
      .set('x-correlation-id', 'bad id with spaces; DROP TABLE orders');
    assert.equal(res.status, 200);
    assert.match(res.headers['x-correlation-id'], /^[0-9a-f-]{36}$/);

    const huge = await request(app)
      .post('/api/orders')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ userId: 1, items: [], padding: 'x'.repeat(1100000) }));
    assert.equal(huge.status, 413);
    assert.equal(huge.body.error, 'PAYLOAD_TOO_LARGE');
  });
});
