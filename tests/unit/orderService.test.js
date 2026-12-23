import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createOrderService } from '../../src/services/orderService.js';
import {
  ConflictError,
  InsufficientStockError,
  NotFoundError,
  PaymentFailedError,
} from '../../src/utils/errors.js';

const silentLog = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};

function createMockHarness(initialProducts, initialOrders = []) {
  const state = {
    products: new Map(initialProducts.map((p) => [p.id, { ...p }])),
    users: new Map([[1, { id: 1, email: 'alice@example.com' }]]),
    orders: new Map(initialOrders.map((o) => [o.id, { ...o }])),
    orderItems: [],
    payments: [],
    events: [],
    nextOrderId: initialOrders.length + 1,
    committed: 0,
    rolledBack: 0,
  };

  async function runInTransaction(work) {
    // Snapshot state to accurately simulate PostgreSQL rollback
    const snapshot = structuredClone({
      products: Array.from(state.products.entries()),
      orders: Array.from(state.orders.entries()),
      orderItems: state.orderItems,
      payments: state.payments,
      nextOrderId: state.nextOrderId,
    });

    state.events.push('BEGIN');
    try {
      const result = await work({}, 'mock-txn-id');
      state.events.push('COMMIT');
      state.committed += 1;
      return result;
    } catch (err) {
      state.events.push('ROLLBACK');
      state.rolledBack += 1;
      state.products = new Map(snapshot.products);
      state.orders = new Map(snapshot.orders);
      state.orderItems = snapshot.orderItems;
      state.payments = snapshot.payments;
      state.nextOrderId = snapshot.nextOrderId;
      throw err;
    }
  }

  const userRepo = {
    async findById(id) {
      return state.users.get(id) || null;
    },
  };

  const productRepo = {
    async lockByIds(_client, ids) {
      state.events.push(`LOCK:${[...ids].sort((a, b) => a - b).join(',')}`);
      return [...new Set(ids)]
        .sort((a, b) => a - b)
        .map((id) => state.products.get(id))
        .filter(Boolean);
    },
    async decrementStock(_client, productId, qty) {
      const p = state.products.get(productId);
      if (!p || p.stock < qty) return null;
      p.stock -= qty;
      return { id: p.id, stock: p.stock };
    },
    async incrementStock(_client, productId, qty) {
      const p = state.products.get(productId);
      p.stock += qty;
      return { id: p.id, stock: p.stock };
    },
  };

  const orderRepo = {
    async findByIdempotencyKey(key) {
      for (const order of state.orders.values()) {
        if (order.idempotency_key === key) return order;
      }
      return null;
    },
    async create(_client, { userId, status, totalAmount, idempotencyKey }) {
      const order = {
        id: state.nextOrderId++,
        user_id: userId,
        status,
        total_amount: totalAmount,
        idempotency_key: idempotencyKey,
        created_at: new Date(),
      };
      state.orders.set(order.id, order);
      return order;
    },
    async createItem(_client, item) {
      state.orderItems.push(item);
      return item;
    },
    async lockById(_client, orderId) {
      return state.orders.get(orderId) || null;
    },
    async findItemsByOrderId(_client, orderId) {
      return state.orderItems.filter((item) => item.orderId === orderId).map((item) => ({
        product_id: item.productId,
        quantity: item.quantity,
      }));
    },
    async updateStatus(_client, orderId, status) {
      const order = state.orders.get(orderId);
      order.status = status;
      return order;
    },
    async findDetailsById(orderId) {
      const order = state.orders.get(orderId);
      if (!order) return [];
      const items = state.orderItems.filter((i) => i.orderId === orderId);
      return items.map((item) => ({
        order_id: order.id,
        order_status: order.status,
        total_amount: order.total_amount,
        order_created_at: order.created_at,
        user_id: 1,
        user_email: 'alice@example.com',
        product_id: item.productId,
        product_name: state.products.get(item.productId).name,
        quantity: item.quantity,
        item_price: item.price,
      }));
    },
  };

  const paymentRepo = {
    async create(_client, payment) {
      state.payments.push(payment);
      return payment;
    },
  };

  const paymentService = {
    async processPayment({ orderId, amount, simulateFailure }) {
      if (simulateFailure) {
        throw new PaymentFailedError('Simulated decline');
      }
      return { transactionRef: `mock_${orderId}`, status: 'succeeded', amount };
    },
  };

  const service = createOrderService({
    runInTransaction,
    userRepo,
    productRepo,
    orderRepo,
    paymentRepo,
    paymentService,
    log: silentLog,
  });

  return { service, state };
}

describe('orderService (unit - mocked transaction harness)', () => {
  it('commits order, items, payment, and decrements stock atomically', async () => {
    const { service, state } = createMockHarness([
      { id: 1, name: 'Keyboard', price: '100.00', stock: 5 },
      { id: 2, name: 'Mouse', price: '25.50', stock: 10 },
    ]);

    const result = await service.createOrder({
      userId: 1,
      items: [
        { productId: 2, quantity: 2 },
        { productId: 1, quantity: 1 },
      ],
    });

    assert.equal(result.status, 'processing');
    assert.equal(result.totalAmount, 151);
    assert.equal(state.products.get(1).stock, 4);
    assert.equal(state.products.get(2).stock, 8);
    assert.equal(state.orders.size, 1);
    assert.equal(state.orderItems.length, 2);
    assert.equal(state.payments.length, 1);
    assert.equal(state.committed, 1);
    assert.ok(state.events.includes('LOCK:1,2'), 'Should lock products in sorted ID order');
  });

  it('rolls back entire transaction when one item is out of stock', async () => {
    const { service, state } = createMockHarness([
      { id: 1, name: 'Keyboard', price: '100.00', stock: 5 },
      { id: 5, name: 'Headphones', price: '200.00', stock: 0 },
    ]);

    await assert.rejects(
      () =>
        service.createOrder({
          userId: 1,
          items: [
            { productId: 1, quantity: 1 },
            { productId: 5, quantity: 1 },
          ],
        }),
      InsufficientStockError
    );

    assert.equal(state.products.get(1).stock, 5);
    assert.equal(state.products.get(5).stock, 0);
    assert.equal(state.orders.size, 0);
    assert.equal(state.orderItems.length, 0);
    assert.equal(state.payments.length, 0);
    assert.equal(state.rolledBack, 1);
  });

  it('rolls back stock and order records when payment fails', async () => {
    const { service, state } = createMockHarness([
      { id: 1, name: 'Keyboard', price: '100.00', stock: 5 },
    ]);

    await assert.rejects(
      () =>
        service.createOrder({
          userId: 1,
          items: [{ productId: 1, quantity: 2 }],
          simulatePaymentFailure: true,
        }),
      PaymentFailedError
    );

    assert.equal(state.products.get(1).stock, 5);
    assert.equal(state.orders.size, 0);
    assert.equal(state.orderItems.length, 0);
    assert.equal(state.payments.length, 0);
    assert.equal(state.rolledBack, 1);
  });

  it('throws NotFoundError for missing user or product', async () => {
    const { service, state } = createMockHarness([
      { id: 1, name: 'Keyboard', price: '100.00', stock: 5 },
    ]);

    await assert.rejects(
      () => service.createOrder({ userId: 999, items: [{ productId: 1, quantity: 1 }] }),
      NotFoundError
    );
    await assert.rejects(
      () => service.createOrder({ userId: 1, items: [{ productId: 999, quantity: 1 }] }),
      NotFoundError
    );
    assert.equal(state.rolledBack, 2);
  });

  it('replays existing order for matching Idempotency-Key and rejects conflicting user', async () => {
    const { service, state } = createMockHarness([
      { id: 1, name: 'Keyboard', price: '100.00', stock: 5 },
    ]);

    const first = await service.createOrder({
      userId: 1,
      items: [{ productId: 1, quantity: 1 }],
      idempotencyKey: 'idem-001',
    });
    assert.equal(first.idempotentReplay, false);
    assert.equal(state.products.get(1).stock, 4);

    const replay = await service.createOrder({
      userId: 1,
      items: [{ productId: 1, quantity: 1 }],
      idempotencyKey: 'idem-001',
    });
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.orderId, first.orderId);
    assert.equal(state.products.get(1).stock, 4);

    // Same user, different quantity -> 409 Conflict
    await assert.rejects(
      () =>
        service.createOrder({
          userId: 1,
          items: [{ productId: 1, quantity: 2 }],
          idempotencyKey: 'idem-001',
        }),
      ConflictError
    );

    state.users.set(2, { id: 2, email: 'bob@example.com' });
    await assert.rejects(
      () =>
        service.createOrder({
          userId: 2,
          items: [{ productId: 1, quantity: 1 }],
          idempotencyKey: 'idem-001',
        }),
      ConflictError
    );
  });

  it('cancels an order once and stays idempotent on repeat cancellation', async () => {
    const { service, state } = createMockHarness([
      { id: 1, name: 'Keyboard', price: '100.00', stock: 5 },
    ]);

    const created = await service.createOrder({
      userId: 1,
      items: [{ productId: 1, quantity: 2 }],
    });
    assert.equal(state.products.get(1).stock, 3);

    const firstCancel = await service.cancelOrder(created.orderId);
    assert.deepEqual(firstCancel, { orderId: created.orderId, status: 'cancelled' });
    assert.equal(state.products.get(1).stock, 5);

    const secondCancel = await service.cancelOrder(created.orderId);
    assert.deepEqual(secondCancel, { orderId: created.orderId, status: 'cancelled' });
    assert.equal(state.products.get(1).stock, 5);
  });

  it('throws NotFoundError when cancelling a non-existent order', async () => {
    const { service } = createMockHarness([]);
    await assert.rejects(() => service.cancelOrder(404), NotFoundError);
  });
});
