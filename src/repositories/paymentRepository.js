export const paymentRepository = {
  /**
   * Inserts a payment record within an active transaction.
   */
  async create(client, { orderId, amount, status, transactionRef = null }) {
    const { rows } = await client.query(
      `INSERT INTO payments (order_id, amount, status, transaction_ref)
       VALUES ($1, $2, $3, $4)
       RETURNING id, order_id, amount, status, transaction_ref, created_at`,
      [orderId, amount, status, transactionRef]
    );
    return rows[0];
  },
};
