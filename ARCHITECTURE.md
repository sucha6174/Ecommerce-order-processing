# Architecture & Transaction Design

This document captures the concrete transaction boundaries, concurrency guarantees, connection pool lifecycle, and security boundaries implemented in this codebase.

## 1. Layered Architecture

```text
HTTP Request
  -> Express Security & Parsing (helmet, express.json 1mb limit)
  -> requestLogger (sanitized correlation ID)
  -> Route Handler (src/routes/*)
  -> Controller (src/controllers/*)      # Input validation & HTTP status mapping
  -> Service (src/services/*)            # Transaction orchestration & business rules
  -> Repository (src/repositories/*)     # Parameterized SQL queries & row locks
  -> database.js (pg.Pool)               # Client acquisition, BEGIN/COMMIT/ROLLBACK
  -> PostgreSQL 16
```

- Controllers never execute SQL or manage transactions.
- Repositories accept an optional `client` so every query inside a transaction runs on the exact same PostgreSQL session.
- `orderService` accepts injected dependencies via `createOrderService()` for isolated unit testing while production wires directly to `withTransaction` and PostgreSQL repositories.

## 2. Transaction Boundaries

All multi-write workflows execute through `withTransaction()` in `src/config/database.js`:

1. Acquire a single dedicated `pg.PoolClient`.
2. Execute `BEGIN ISOLATION LEVEL READ COMMITTED`.
3. Run the entire workflow using that `client`.
4. Call `COMMIT` only after every statement succeeds.
5. On any error before `COMMIT`, execute `ROLLBACK` and swallow secondary rollback failures so the root error propagates cleanly.
6. If `COMMIT` itself throws, log `TRANSACTION_COMMIT_ERROR` without issuing `ROLLBACK` on an already-released client.
7. Always release the client in `finally` to prevent connection pool leaks.

### Order Creation (`POST /api/orders`)

Inside one transaction:
1. Optional `Idempotency-Key` lookup (if found, verify matching `userId` and normalized `items`; mismatch returns `409 Conflict`).
2. Verify `users` row exists (`404` otherwise).
3. Lock all target `products` rows with `ORDER BY id ASC FOR UPDATE`.
4. Verify existence and `stock >= requestedQuantity` for every item (`400 INSUFFICIENT_STOCK` otherwise).
5. Decrement stock via guarded `UPDATE products SET stock = stock - $1, version = version + 1, updated_at = NOW() WHERE id = $2 AND stock >= $1`.
6. Compute `totalAmount` from locked DB prices using integer-cents arithmetic (`src/utils/money.js`).
7. Insert `orders` (`status = 'processing'`).
8. Insert `order_items` with unit price snapshots.
9. Run decoupled mock payment (`src/services/paymentService.js`). Declines throw `PaymentFailedError` (`402`), rolling back steps 5–8.
10. Insert `payments` (`status = 'succeeded'`, `transaction_ref`).
11. `COMMIT`, then return `201 Created` (or `200 OK` on idempotent replay).

If two concurrent requests share an unseen `Idempotency-Key`, PostgreSQL's `UNIQUE (idempotency_key)` constraint triggers `23505` on the second transaction, which rolls back, reads the committed order, verifies payload equivalence, and returns `200 OK` (or `409 Conflict` if mismatched).

### Order Cancellation (`PUT /api/orders/:orderId/cancel`)

Inside one transaction:
1. Lock the `orders` row with `SELECT ... WHERE id = $1 FOR UPDATE`.
2. If not found, roll back and return `404`.
3. If `status === 'cancelled'`, commit immediately (no stock mutation) and return `200 OK`.
4. Load `order_items` sorted by `product_id ASC`.
5. Lock product rows with `ORDER BY id ASC FOR UPDATE`.
6. Update `orders.status = 'cancelled'`.
7. Increment `products.stock` for each line item.
8. `COMMIT` and return `200 OK`.

Locking `orders` before reading `status` guarantees simultaneous cancellation requests serialize strictly and never double-restore stock.

## 3. Lock Ordering & Deadlock Prevention

| Workflow | Lock Order |
|---|---|
| `createOrder` | `products` sorted ascending by `id` |
| `cancelOrder` | `orders` row (`id`), then `products` sorted ascending by `id` |

Because neither workflow acquires `orders` locks after `products` locks, and both acquire `products` locks in identical ascending `id` order, lock-wait cycles cannot form between concurrent orders or concurrent order + cancel operations.

## 4. Defense-in-Depth Constraints

| Layer | Mechanism |
|---|---|
| Validation | Strict positive integer checks, duplicate item aggregation, 100-item cap, 1 MB JSON body limit |
| Locking | `SELECT ... FOR UPDATE` in deterministic ascending ID order |
| Conditional SQL | `UPDATE products ... WHERE id = $2 AND stock >= $1` |
| PostgreSQL Schema | `CHECK (stock >= 0)`, `CHECK (price >= 0)`, `CHECK (quantity > 0)`, `CHECK (status IN (...))`, FKs, `UNIQUE (order_id, product_id)`, `UNIQUE (idempotency_key)`, `UNIQUE (email)` |
| Durability | WAL-backed `COMMIT` before HTTP response; Docker named volume `postgres_data` |

## 5. Connection Pool Configuration

Configured via environment variables in `src/config/env.js`:
- `PG_POOL_MAX` (default `20`): Caps concurrent PostgreSQL backends.
- `PG_POOL_MIN` (default `0` in code, `2` in Compose/`.env.example`): Keeps warm idle connections ready.
- `PG_POOL_IDLE_TIMEOUT_MS` (default `30000`): Evicts idle connections.
- `PG_POOL_CONN_TIMEOUT_MS` (default `5000`): Fails fast instead of hanging indefinitely under exhaustion.
- `PG_STATEMENT_TIMEOUT_MS` (default `15000`): Prevents runaway queries from holding row locks indefinitely.

## 6. Security Boundaries

- **Implemented:** Parameterized SQL throughout (zero string concatenation of user input), Helmet HTTP headers, `x-powered-by` disabled, non-root Docker user (`node`), salted `scrypt` password hashes for seed users, no hardcoded credentials in source code, strict input validation, sanitized `x-correlation-id` headers, client-safe `500` error messages.
- **Not Implemented (Out of Scope / Future Work):** Authentication & authorization (endpoints accept `userId` directly per task contract), real external payment gateway (mock runs in-process; production should use an asynchronous transactional outbox + webhooks), rate limiting, and TLS termination (expected at reverse proxy/load balancer).
- **Test Toggle:** `x-simulate-payment-failure: true` is gated by `ENABLE_PAYMENT_FAILURE_SIMULATION` (defaults to `true` for local/evaluation rollback tests; set to `false` in production).
