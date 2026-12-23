import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createPaymentService } from '../../src/services/paymentService.js';
import { PaymentFailedError } from '../../src/utils/errors.js';

describe('paymentService (unit)', () => {
  it('succeeds for normal amounts below threshold', async () => {
    const service = createPaymentService({ failThreshold: 1000, simulatedDelayMs: 0 });
    const result = await service.processPayment({ orderId: 10, amount: 259.98 });

    assert.equal(result.status, 'succeeded');
    assert.equal(result.amount, 259.98);
    assert.match(result.transactionRef, /^mock_txn_10_/);
  });

  it('throws PaymentFailedError when simulateFailure flag is true', async () => {
    const service = createPaymentService({ failThreshold: 1000, simulatedDelayMs: 0 });
    await assert.rejects(
      () => service.processPayment({ orderId: 11, amount: 50, simulateFailure: true }),
      PaymentFailedError
    );
  });

  it('throws PaymentFailedError when amount exceeds configured threshold', async () => {
    const service = createPaymentService({ failThreshold: 500, simulatedDelayMs: 0 });
    await assert.rejects(
      () => service.processPayment({ orderId: 12, amount: 500.01 }),
      PaymentFailedError
    );
  });
});
