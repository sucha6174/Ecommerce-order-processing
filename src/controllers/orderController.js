import { env } from '../config/env.js';
import { orderService } from '../services/orderService.js';
import {
  parsePositiveInt,
  validateCreateOrderBody,
  validateIdempotencyKey,
} from '../middleware/validate.js';
import { ValidationError } from '../utils/errors.js';

const VALID_STATUSES = new Set(['pending', 'processing', 'cancelled']);

export async function createOrder(req, res, next) {
  try {
    const { userId, items } = validateCreateOrderBody(req.body);
    const idempotencyKey = validateIdempotencyKey(req.header('idempotency-key'));
    const simulatePaymentFailure =
      env.payment.enableFailureSimulationHeader &&
      String(req.header('x-simulate-payment-failure') || '').toLowerCase() === 'true';

    const result = await orderService.createOrder({
      userId,
      items,
      idempotencyKey,
      simulatePaymentFailure,
      correlationId: req.correlationId,
    });

    const statusCode = result.idempotentReplay ? 200 : 201;
    return res.status(statusCode).json({
      orderId: result.orderId,
      status: result.status,
      totalAmount: result.totalAmount,
    });
  } catch (err) {
    return next(err);
  }
}

export async function getOrderById(req, res, next) {
  try {
    const orderId = parsePositiveInt(req.params.orderId, 'orderId');
    const order = await orderService.getOrderById(orderId);
    return res.status(200).json(order);
  } catch (err) {
    return next(err);
  }
}

export async function listOrders(req, res, next) {
  try {
    const filters = {};
    if (req.query.userId !== undefined) {
      filters.userId = parsePositiveInt(req.query.userId, 'userId');
    }
    if (req.query.status !== undefined) {
      const status = String(req.query.status).trim().toLowerCase();
      if (!VALID_STATUSES.has(status)) {
        throw new ValidationError(
          `status must be one of: ${Array.from(VALID_STATUSES).join(', ')}`
        );
      }
      filters.status = status;
    }

    const orders = await orderService.listOrders(filters);
    return res.status(200).json(orders);
  } catch (err) {
    return next(err);
  }
}

export async function cancelOrder(req, res, next) {
  try {
    const orderId = parsePositiveInt(req.params.orderId, 'orderId');
    const result = await orderService.cancelOrder(orderId, {
      correlationId: req.correlationId,
    });
    return res.status(200).json({
      orderId: result.orderId,
      status: result.status,
    });
  } catch (err) {
    return next(err);
  }
}
