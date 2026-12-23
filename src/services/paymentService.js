import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { PaymentFailedError } from '../utils/errors.js';

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Decoupled in-process mock payment processor.
 * Avoids external network calls inside database transactions so row locks
 * stay short and failure rollback behavior is deterministic.
 */
export function createPaymentService(options = {}) {
  const failThreshold = options.failThreshold ?? env.payment.failThreshold;
  const simulatedDelayMs = options.simulatedDelayMs ?? env.payment.simulatedDelayMs;

  return {
    async processPayment({ orderId, amount, simulateFailure = false }) {
      if (simulatedDelayMs > 0) {
        await delay(simulatedDelayMs);
      }

      if (simulateFailure) {
        throw new PaymentFailedError('Payment declined by simulated failure trigger', {
          orderId,
          reason: 'simulated_decline',
        });
      }

      if (Number(amount) > failThreshold) {
        throw new PaymentFailedError(
          `Payment declined: amount ${amount} exceeds mock threshold ${failThreshold}`,
          {
            orderId,
            reason: 'limit_exceeded',
          }
        );
      }

      return {
        transactionRef: `mock_txn_${orderId}_${crypto.randomBytes(6).toString('hex')}`,
        status: 'succeeded',
        amount: Number(amount),
      };
    },
  };
}

export const paymentService = createPaymentService();
