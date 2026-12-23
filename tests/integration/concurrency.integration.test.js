import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { pool, closePool } from '../../src/config/database.js';

describe('Concurrency & Race-Condition Safety (PostgreSQL integration)', () => {
  let app;
  let productAId;
  let productBId;
  const createdOrderIds = [];

  before(async () => {
    app = createApp();

    const prodA = await pool.query(
      `INSERT INTO products (name, price, stock)
       VALUES ($1, $2, $3)
       RETURNING id`,
      ['Concurrency Test Item A', 25.0, 3]
    );
    const prodB = await pool.query(
      `INSERT INTO products (name, price, stock)
       VALUES ($1, $2, $3)
       RETURNING id`,
      ['Concurrency Test Item B', 40.0, 10]
    );
    productAId = prodA.rows[0].id;
    productBId = prodB.rows[0].id;
  });

  after(async () => {
    if (createdOrderIds.length > 0) {
      await pool.query('DELETE FROM orders WHERE id = ANY($1::int[])', [createdOrderIds]);
    }
    await pool.query('DELETE FROM products WHERE id = ANY($1::int[])', [
      [productAId, productBId],
    ]);
    await closePool();
  });

  it('prevents overselling when 10 concurrent requests compete for 3 remaining units', async () => {
    const requests = Array.from({ length: 10 }, () =>
      request(app)
        .post('/api/orders')
        .send({
          userId: 1,
          items: [{ productId: productAId, quantity: 1 }],
        })
    );

    const responses = await Promise.all(requests);
    const succeeded = responses.filter((r) => r.status === 201);
    const rejected = responses.filter((r) => r.status === 400);

    for (const r of succeeded) {
      createdOrderIds.push(r.body.orderId);
    }

    assert.equal(succeeded.length, 3, 'Exactly 3 orders must succeed');
    assert.equal(rejected.length, 7, 'Exactly 7 orders must fail with 400');

    const stockRes = await pool.query('SELECT stock FROM products WHERE id = $1', [
      productAId,
    ]);
    assert.equal(stockRes.rows[0].stock, 0, 'Final stock must be exactly 0');
  });

  it('handles concurrent multi-item orders in reverse item order without deadlocking', async () => {
    await pool.query('UPDATE products SET stock = 10 WHERE id = ANY($1::int[])', [
      [productAId, productBId],
    ]);

    const req1 = request(app)
      .post('/api/orders')
      .send({
        userId: 1,
        items: [
          { productId: productAId, quantity: 1 },
          { productId: productBId, quantity: 1 },
        ],
      });

    const req2 = request(app)
      .post('/api/orders')
      .send({
        userId: 2,
        items: [
          { productId: productBId, quantity: 1 },
          { productId: productAId, quantity: 1 },
        ],
      });

    const req3 = request(app)
      .post('/api/orders')
      .send({
        userId: 1,
        items: [
          { productId: productAId, quantity: 1 },
          { productId: productBId, quantity: 1 },
        ],
      });

    const req4 = request(app)
      .post('/api/orders')
      .send({
        userId: 2,
        items: [
          { productId: productBId, quantity: 1 },
          { productId: productAId, quantity: 1 },
        ],
      });

    const responses = await Promise.all([req1, req2, req3, req4]);
    for (const res of responses) {
      assert.equal(res.status, 201);
      createdOrderIds.push(res.body.orderId);
    }

    const stocks = await pool.query(
      'SELECT id, stock FROM products WHERE id = ANY($1::int[]) ORDER BY id ASC',
      [[productAId, productBId]]
    );
    assert.equal(stocks.rows[0].stock, 6);
    assert.equal(stocks.rows[1].stock, 6);
  });

  it('restores stock exactly once under 5 simultaneous cancel requests', async () => {
    const stockBefore = (
      await pool.query('SELECT stock FROM products WHERE id = $1', [productBId])
    ).rows[0].stock;

    const createRes = await request(app)
      .post('/api/orders')
      .send({
        userId: 1,
        items: [{ productId: productBId, quantity: 2 }],
      });
    assert.equal(createRes.status, 201);
    const orderId = createRes.body.orderId;
    createdOrderIds.push(orderId);

    const cancelResponses = await Promise.all(
      Array.from({ length: 5 }, () => request(app).put(`/api/orders/${orderId}/cancel`))
    );

    for (const res of cancelResponses) {
      assert.equal(res.status, 200);
      assert.deepEqual(res.body, { orderId, status: 'cancelled' });
    }

    const stockAfter = (
      await pool.query('SELECT stock FROM products WHERE id = $1', [productBId])
    ).rows[0].stock;
    assert.equal(stockAfter, stockBefore);
  });

  it('creates only one order under 5 simultaneous requests sharing the same Idempotency-Key', async () => {
    const key = `concurrent-idem-${Date.now()}`;
    const stockBefore = (
      await pool.query('SELECT stock FROM products WHERE id = $1', [productBId])
    ).rows[0].stock;

    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(app)
          .post('/api/orders')
          .set('Idempotency-Key', key)
          .send({
            userId: 1,
            items: [{ productId: productBId, quantity: 1 }],
          })
      )
    );

    for (const res of responses) {
      assert.ok(res.status === 200 || res.status === 201, `Unexpected status ${res.status}`);
    }

    const orderIds = new Set(responses.map((r) => r.body.orderId));
    assert.equal(orderIds.size, 1, 'All concurrent retries must resolve to the same orderId');
    createdOrderIds.push(...orderIds);

    const stockAfter = (
      await pool.query('SELECT stock FROM products WHERE id = $1', [productBId])
    ).rows[0].stock;
    assert.equal(stockAfter, stockBefore - 1);
  });

  it('handles simultaneous order creation and cancellation on overlapping products without deadlock', async () => {
    await pool.query('UPDATE products SET stock = 10 WHERE id = ANY($1::int[])', [
      [productAId, productBId],
    ]);

    // Seed two orders to cancel concurrently while new orders are being placed
    const seedOrder1 = await request(app)
      .post('/api/orders')
      .send({
        userId: 1,
        items: [
          { productId: productAId, quantity: 1 },
          { productId: productBId, quantity: 1 },
        ],
      });
    const seedOrder2 = await request(app)
      .post('/api/orders')
      .send({
        userId: 2,
        items: [
          { productId: productBId, quantity: 1 },
          { productId: productAId, quantity: 1 },
        ],
      });
    assert.equal(seedOrder1.status, 201);
    assert.equal(seedOrder2.status, 201);
    createdOrderIds.push(seedOrder1.body.orderId, seedOrder2.body.orderId);

    // Stock is now 8 each. Cancel 2 orders (+2 each) while creating 2 orders (-2 each) => final 8 each
    const mixedOps = await Promise.all([
      request(app).put(`/api/orders/${seedOrder1.body.orderId}/cancel`),
      request(app)
        .post('/api/orders')
        .send({
          userId: 1,
          items: [
            { productId: productBId, quantity: 1 },
            { productId: productAId, quantity: 1 },
          ],
        }),
      request(app).put(`/api/orders/${seedOrder2.body.orderId}/cancel`),
      request(app)
        .post('/api/orders')
        .send({
          userId: 2,
          items: [
            { productId: productAId, quantity: 1 },
            { productId: productBId, quantity: 1 },
          ],
        }),
    ]);

    assert.equal(mixedOps[0].status, 200);
    assert.equal(mixedOps[1].status, 201);
    assert.equal(mixedOps[2].status, 200);
    assert.equal(mixedOps[3].status, 201);
    createdOrderIds.push(mixedOps[1].body.orderId, mixedOps[3].body.orderId);

    const stocks = await pool.query(
      'SELECT id, stock FROM products WHERE id = ANY($1::int[]) ORDER BY id ASC',
      [[productAId, productBId]]
    );
    assert.equal(stocks.rows[0].stock, 8);
    assert.equal(stocks.rows[1].stock, 8);
  });
});
