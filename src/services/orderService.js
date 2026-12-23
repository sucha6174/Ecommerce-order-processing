import { withTransaction } from '../config/database.js';
import { userRepository } from '../repositories/userRepository.js';
import { productRepository } from '../repositories/productRepository.js';
import { orderRepository } from '../repositories/orderRepository.js';
import { paymentRepository } from '../repositories/paymentRepository.js';
import { paymentService as defaultPaymentService } from './paymentService.js';
import {
  ConflictError,
  InsufficientStockError,
  NotFoundError,
} from '../utils/errors.js';
import { calculateTotalCents, fromCents, toMoneyNumber } from '../utils/money.js';
import { logger } from '../utils/logger.js';

function formatOrderDetails(rows) {
  const first = rows[0];
  return {
    orderId: first.order_id,
    status: first.order_status,
    totalAmount: toMoneyNumber(first.total_amount),
    createdAt:
      first.order_created_at instanceof Date
        ? first.order_created_at.toISOString()
        : new Date(first.order_created_at).toISOString(),
    user: {
      id: first.user_id,
      email: first.user_email,
    },
    items: rows
      .filter((row) => row.product_id !== null)
      .map((row) => ({
        productId: row.product_id,
        productName: row.product_name,
        quantity: row.quantity,
        price: toMoneyNumber(row.item_price),
      })),
  };
}

function itemsMatch(existingItems, requestedItems) {
  if (existingItems.length !== requestedItems.length) {
    return false;
  }
  const normalizedExisting = existingItems
    .map((item) => ({
      productId: item.product_id ?? item.productId,
      quantity: item.quantity,
    }))
    .sort((a, b) => a.productId - b.productId);

  return requestedItems.every(
    (reqItem, index) =>
      reqItem.productId === normalizedExisting[index].productId &&
      reqItem.quantity === normalizedExisting[index].quantity
  );
}

async function buildReplayResponse(orderRepo, client, existingOrder, userId, sortedItems) {
  if (existingOrder.user_id !== userId) {
    throw new ConflictError(
      'Idempotency-Key is already associated with a different user'
    );
  }
  const existingItems = await orderRepo.findItemsByOrderId(client, existingOrder.id);
  if (!itemsMatch(existingItems, sortedItems)) {
    throw new ConflictError(
      'Idempotency-Key was already used with different order items'
    );
  }
  return {
    orderId: existingOrder.id,
    status: existingOrder.status,
    totalAmount: toMoneyNumber(existingOrder.total_amount),
    idempotentReplay: true,
  };
}

export function createOrderService({
  runInTransaction = withTransaction,
  userRepo = userRepository,
  productRepo = productRepository,
  orderRepo = orderRepository,
  paymentRepo = paymentRepository,
  paymentService = defaultPaymentService,
  log = logger,
} = {}) {
  return {
    /**
     * Atomically creates an order, decrements product inventory with deterministic
     * row locking, creates order_items, processes mock payment, and records payment.
     * Any failure triggers a full PostgreSQL ROLLBACK.
     */
    async createOrder({
      userId,
      items,
      idempotencyKey = null,
      simulatePaymentFailure = false,
      correlationId = undefined,
    }) {
      // Ensure deterministic ascending product ID order regardless of caller
      const sortedItems = [...items].sort((a, b) => a.productId - b.productId);
      const productIds = sortedItems.map((item) => item.productId);

      try {
        return await runInTransaction(
          async (client, txnId) => {
            if (idempotencyKey) {
              const existing = await orderRepo.findByIdempotencyKey(
                idempotencyKey,
                client
              );
              if (existing) {
                log.info('ORDER_IDEMPOTENCY_HIT', {
                  transaction_id: txnId,
                  correlation_id: correlationId,
                  order_id: existing.id,
                });
                return buildReplayResponse(orderRepo, client, existing, userId, sortedItems);
              }
            }

            const user = await userRepo.findById(userId, client);
            if (!user) {
              throw new NotFoundError(`User ${userId} not found`);
            }

            // Acquire FOR UPDATE row locks in sorted productId order (deadlock safe)
            const lockedProducts = await productRepo.lockByIds(client, productIds);
            const productMap = new Map(lockedProducts.map((p) => [p.id, p]));

            for (const item of sortedItems) {
              const product = productMap.get(item.productId);
              if (!product) {
                throw new NotFoundError(`Product ${item.productId} not found`);
              }
              if (product.stock < item.quantity) {
                throw new InsufficientStockError(
                  `Insufficient stock for product ${product.id} (${product.name})`,
                  {
                    productId: product.id,
                    requested: item.quantity,
                    available: product.stock,
                  }
                );
              }
            }

            log.info('INVENTORY_VALIDATED', {
              transaction_id: txnId,
              correlation_id: correlationId,
              item_count: sortedItems.length,
            });

            // Guarded stock decrement (defense-in-depth alongside FOR UPDATE & CHECK constraint)
            const pricedItems = [];
            for (const item of sortedItems) {
              const product = productMap.get(item.productId);
              const updated = await productRepo.decrementStock(
                client,
                item.productId,
                item.quantity
              );
              if (!updated) {
                throw new InsufficientStockError(
                  `Insufficient stock for product ${product.id} (${product.name})`,
                  {
                    productId: product.id,
                    requested: item.quantity,
                    available: product.stock,
                  }
                );
              }
              pricedItems.push({
                productId: item.productId,
                quantity: item.quantity,
                price: toMoneyNumber(product.price),
              });
            }

            const totalAmount = fromCents(calculateTotalCents(pricedItems));

            const order = await orderRepo.create(client, {
              userId,
              status: 'processing',
              totalAmount,
              idempotencyKey,
            });

            for (const item of pricedItems) {
              await orderRepo.createItem(client, {
                orderId: order.id,
                productId: item.productId,
                quantity: item.quantity,
                price: item.price,
              });
            }

            const paymentResult = await paymentService.processPayment({
              orderId: order.id,
              amount: totalAmount,
              simulateFailure: simulatePaymentFailure,
            });

            await paymentRepo.create(client, {
              orderId: order.id,
              amount: totalAmount,
              status: paymentResult.status,
              transactionRef: paymentResult.transactionRef,
            });

            log.info('ORDER_CREATED', {
              transaction_id: txnId,
              correlation_id: correlationId,
              order_id: order.id,
              total_amount: totalAmount,
            });

            return {
              orderId: order.id,
              status: order.status,
              totalAmount,
              idempotentReplay: false,
            };
          },
          {
            operation: 'create_order',
            transactionId: correlationId,
          }
        );
      } catch (err) {
        // Handle concurrent duplicate Idempotency-Key race hitting UNIQUE constraint
        if (
          idempotencyKey &&
          err.code === '23505' &&
          String(err.constraint || '').includes('idempotency_key')
        ) {
          const existing = await orderRepo.findByIdempotencyKey(idempotencyKey);
          if (existing) {
            return buildReplayResponse(orderRepo, null, existing, userId, sortedItems);
          }
        }
        throw err;
      }
    },

    /**
     * Retrieves full order details (order, user, items) via a single SQL join.
     */
    async getOrderById(orderId) {
      const rows = await orderRepo.findDetailsById(orderId);
      if (rows.length === 0) {
        throw new NotFoundError(`Order ${orderId} not found`);
      }
      return formatOrderDetails(rows);
    },

    /**
     * Lists orders with optional filters using batched loading (no N+1).
     */
    async listOrders(filters = {}) {
      const result = await orderRepo.findAll(filters);
      if (Array.isArray(result)) {
        return [];
      }

      const itemsByOrder = new Map();
      for (const item of result.items) {
        if (!itemsByOrder.has(item.order_id)) {
          itemsByOrder.set(item.order_id, []);
        }
        itemsByOrder.get(item.order_id).push({
          productId: item.product_id,
          productName: item.product_name,
          quantity: item.quantity,
          price: toMoneyNumber(item.item_price),
        });
      }

      return result.orders.map((order) => ({
        orderId: order.order_id,
        status: order.order_status,
        totalAmount: toMoneyNumber(order.total_amount),
        createdAt:
          order.order_created_at instanceof Date
            ? order.order_created_at.toISOString()
            : new Date(order.order_created_at).toISOString(),
        user: {
          id: order.user_id,
          email: order.user_email,
        },
        items: itemsByOrder.get(order.order_id) || [],
      }));
    },

    /**
     * Atomically cancels an order and restores product inventory.
     * Strictly idempotent: locking the order row first guarantees concurrent or
     * repeated cancellations return 200 OK without restoring stock more than once.
     */
    async cancelOrder(orderId, { correlationId = undefined } = {}) {
      return runInTransaction(
        async (client, txnId) => {
          const order = await orderRepo.lockById(client, orderId);
          if (!order) {
            throw new NotFoundError(`Order ${orderId} not found`);
          }

          if (order.status === 'cancelled') {
            log.info('ORDER_CANCEL_IDEMPOTENT_HIT', {
              transaction_id: txnId,
              correlation_id: correlationId,
              order_id: order.id,
            });
            return {
              orderId: order.id,
              status: 'cancelled',
            };
          }

          const items = await orderRepo.findItemsByOrderId(client, order.id);

          // Lock products in deterministic ascending ID order to avoid deadlocks with createOrder
          if (items.length > 0) {
            const productIds = items.map((item) => item.product_id);
            await productRepo.lockByIds(client, productIds);
          }

          await orderRepo.updateStatus(client, order.id, 'cancelled');

          for (const item of items) {
            await productRepo.incrementStock(client, item.product_id, item.quantity);
          }

          log.info('ORDER_CANCELLED', {
            transaction_id: txnId,
            correlation_id: correlationId,
            order_id: order.id,
            restored_items: items.length,
          });

          return {
            orderId: order.id,
            status: 'cancelled',
          };
        },
        {
          operation: 'cancel_order',
          transactionId: correlationId,
        }
      );
    },
  };
}

export const orderService = createOrderService();
