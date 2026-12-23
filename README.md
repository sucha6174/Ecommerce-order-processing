# ACID-Compliant E-commerce Order Processing API

A production-oriented REST API for e-commerce order processing built with **Node.js**, **Express**, and **PostgreSQL**, designed around explicit **ACID transactions**, deterministic **row-level locking**, **database-level integrity constraints**, **idempotent operations**, and **containerized reproducibility**.

## Project Demo

[![Watch E-commerce Order Processing API Demo](demo/demo-preview.gif)](demo/ecommerce-order-processing-demo.mp4)

> **Full HD Walkthrough (79s · 1280×720 MP4):** Click the preview above or open [`demo/ecommerce-order-processing-demo.mp4`](demo/ecommerce-order-processing-demo.mp4) ([raw download](https://github.com/sucha6174/Ecommerce-order-processing/raw/main/demo/ecommerce-order-processing-demo.mp4)).
>
> Captured directly from the live Docker Compose stack and PostgreSQL 16 database, demonstrating container startup and health checks, the seeded product catalog, atomic order creation with DB row snapshots, nested order retrieval, `Idempotency-Key` replay and payload-mismatch conflict (`409`), full transaction rollbacks (out-of-stock, partial multi-item, simulated payment decline), double-cancel idempotency, validation and correlated JSON logs, and the passing `41 / 41` automated test suite.

---

## Table of Contents

1. [Project Overview](#project-overview)
2. [Problem Statement](#problem-statement)
3. [Objectives](#objectives)
4. [Key Features](#key-features)
5. [Technology Stack](#technology-stack)
6. [Architecture](#architecture)
7. [Database Schema & Relationships](#database-schema--relationships)
8. [API Endpoint Documentation](#api-endpoint-documentation)
9. [ACID Transaction Implementation](#acid-transaction-implementation)
10. [Concurrency & Deadlock Prevention](#concurrency--deadlock-prevention)
11. [Project Folder Structure](#project-folder-structure)
12. [Environment Configuration](#environment-configuration)
13. [Quick Start with Docker Compose](#quick-start-with-docker-compose)
14. [Local Development (Without Docker)](#local-development-without-docker)
15. [Testing](#testing)
16. [Error Handling Strategy](#error-handling-strategy)
17. [Design Decisions & Trade-offs](#design-decisions--trade-offs)
18. [Limitations & Future Improvements](#limitations--future-improvements)

---

## Project Overview

This service exposes endpoints for listing products, placing multi-item orders atomically, retrieving full order details with nested user and line-item information, and cancelling orders idempotently. It runs inside Docker Compose alongside PostgreSQL 16 with automatic schema initialization, deterministic seed data, health checks, and persistent storage.

## Problem Statement

E-commerce backends fail when inventory counts, order records, and payment statuses drift out of sync under partial failures or concurrent checkouts:

- Two customers concurrently purchasing the last remaining unit can both read `stock = 1`, create orders, and oversell inventory.
- A payment failure after stock deduction or order insertion leaves orphaned rows and phantom inventory loss if statements auto-commit individually.
- Retried cancellation requests over flaky networks can double-restore stock if cancellation is not idempotent.

## Objectives

- Guarantee **all-or-nothing** multi-table order placement and cancellation using explicit PostgreSQL transactions (`BEGIN` / `COMMIT` / `ROLLBACK`).
- Enforce inventory integrity at both the **application layer** and **database schema layer** (`CHECK (stock >= 0)` and foreign keys).
- Prevent race conditions and deadlocks under concurrent orders and cancellations.
- Support **idempotent** order cancellations and optional `Idempotency-Key` order retries.
- Provide reproducible one-command startup via Docker Compose with health checks and automatic database seeding.

## Key Features

- **Explicit ACID Transactions:** Dedicated pooled client per transaction via `withTransaction` (`BEGIN` → work → `COMMIT` / `ROLLBACK` → `release()` in `finally`).
- **Defense-in-Depth Concurrency Control:** Sorted `SELECT ... FOR UPDATE` row locking, guarded `UPDATE ... WHERE stock >= quantity`, and database `CHECK (stock >= 0)`.
- **Deadlock Prevention:** Line items are deduplicated, aggregated, and locked in ascending `product_id` order across both order creation and cancellation.
- **Idempotent Cancellations:** `PUT /api/orders/:orderId/cancel` locks the order row first and returns `200 OK` without modifying inventory if the order is already `cancelled`.
- **Optional Order Creation Idempotency:** `POST /api/orders` accepts an `Idempotency-Key` header backed by a `UNIQUE` database constraint.
- **Decoupled Mock Payment Processor:** Simulates payment inside the transaction boundary with zero external network calls, plus deterministic failure triggers (`x-simulate-payment-failure: true` or `amount > PAYMENT_FAIL_THRESHOLD`) to verify full rollbacks.
- **Integer-Cents Monetary Math:** Avoids floating-point rounding drift when computing totals.
- **Structured JSON Logging:** Logs HTTP requests (with `x-correlation-id`) and transaction lifecycle events (`TRANSACTION_START`, `INVENTORY_VALIDATED`, `TRANSACTION_COMMIT`, `TRANSACTION_ROLLBACK`).
- **Live Health Check:** `GET /health` actively runs `SELECT 1` against PostgreSQL and returns `503` if the database is unreachable.

## Technology Stack

| Layer | Technology |
|---|---|
| Runtime | Node.js 22 LTS (ES Modules) |
| HTTP Framework | Express 4 |
| Security Headers | Helmet |
| Database | PostgreSQL 16 (`pg` connection pool) |
| Configuration | `dotenv` (environment variables, no hardcoded secrets) |
| Containerization | Docker & Docker Compose |
| Testing | Node.js built-in test runner (`node --test`) + Supertest |

## Architecture

### System & Order Transaction Flow

```mermaid
flowchart TD
    Client["Client Application"]
    Router["Express Routes & Controllers"]
    Validator["Validation Middleware"]
    OrderSvc["OrderService"]
    PaymentSvc["PaymentService (Mock)"]
    Pool["pg.Pool (Connection Pool)"]
    PG[("PostgreSQL 16")]

    Client -->|"POST /api/orders"| Router
    Router --> Validator
    Validator --> OrderSvc
    OrderSvc -->|"Acquire dedicated client"| Pool
    Pool -->|"BEGIN (READ COMMITTED)"| PG
    OrderSvc -->|"1. Check user & lock products (ORDER BY id ASC FOR UPDATE)"| PG
    OrderSvc -->|"2. Decrement stock (WHERE stock >= qty)"| PG
    OrderSvc -->|"3. Insert orders & order_items"| PG
    OrderSvc -->|"4. Process simulated payment"| PaymentSvc
    PaymentSvc -->|"Succeeded"| PG
    OrderSvc -->|"5. Insert payments ('succeeded') & COMMIT"| PG
    OrderSvc -->|"Any failure -> ROLLBACK"| PG
    OrderSvc -->|"201 Created / 4xx Error"| Client
```

### Cancellation Flow (Idempotent)

```mermaid
flowchart TD
    Req["PUT /api/orders/:orderId/cancel"] --> Begin["BEGIN Transaction"]
    Begin --> LockOrder["SELECT ... FROM orders WHERE id = $1 FOR UPDATE"]
    LockOrder --> Exists{"Order exists?"}
    Exists -->|"No"| Rollback404["ROLLBACK -> 404 Not Found"]
    Exists -->|"Yes"| AlreadyCancelled{"status === 'cancelled'?"}
    AlreadyCancelled -->|"Yes"| CommitNoOp["COMMIT (no stock mutation) -> 200 OK"]
    AlreadyCancelled -->|"No"| LockProducts["Lock order_items products (ORDER BY id ASC FOR UPDATE)"]
    LockProducts --> UpdateAndRestore["Set status='cancelled' & restore stock"]
    UpdateAndRestore --> Commit200["COMMIT -> 200 OK"]
```

## Database Schema & Relationships

```mermaid
erDiagram
    users ||--o{ orders : places
    orders ||--|{ order_items : contains
    products ||--o{ order_items : referenced_by
    orders ||--o{ payments : records

    users {
        serial id PK
        varchar email UK "NOT NULL"
        varchar password "NOT NULL (scrypt hash)"
        timestamptz created_at
    }

    products {
        serial id PK
        varchar name "NOT NULL"
        decimal price "NOT NULL, CHECK >= 0"
        integer stock "NOT NULL, CHECK >= 0"
        integer version "NOT NULL, DEFAULT 1"
        timestamptz created_at
        timestamptz updated_at
    }

    orders {
        serial id PK
        integer user_id FK "REFERENCES users(id)"
        varchar status "pending | processing | cancelled"
        decimal total_amount "NOT NULL, CHECK >= 0"
        varchar idempotency_key UK "nullable"
        timestamptz created_at
        timestamptz updated_at
    }

    order_items {
        serial id PK
        integer order_id FK "REFERENCES orders(id)"
        integer product_id FK "REFERENCES products(id)"
        integer quantity "NOT NULL, CHECK > 0"
        decimal price "NOT NULL, CHECK >= 0"
    }

    payments {
        serial id PK
        integer order_id FK "REFERENCES orders(id)"
        decimal amount "NOT NULL, CHECK >= 0"
        varchar status "pending | succeeded | failed"
        varchar transaction_ref "nullable"
        timestamptz created_at
    }
```

### Seeded Data (`db/seeds/002_seed_data.sql`)

Mounted directly into `/docker-entrypoint-initdb.d` in `docker-compose.yml` (runs automatically on initial empty database startup):

- **Users:** 3 seeded users (`id = 1`: `alice@example.com`, `id = 2`: `bob@example.com`, `id = 3`: `charlie@example.com`) with salted `scrypt` password hashes.
- **Products:** 6 seeded products, including `id = 1` (`Mechanical Keyboard`, price `129.99`, stock `25`) and `id = 5` (`Noise-Cancelling Headphones`, price `249.00`, stock `0`).
- **Evaluation pointer (`submission.json`):** Maps `testUser.id = 1`, `inStockProductId = 1`, and `outOfStockProductId = 5`.

## API Endpoint Documentation

| Method | Endpoint | Description | Success Status |
|---|---|---|---|
| `GET` | `/health` | Live DB-backed health check (`SELECT 1`) | `200` / `503` |
| `GET` | `/api/products` | List all products ordered by ID | `200` |
| `GET` | `/api/products/:productId` | Fetch a single product by ID | `200` / `404` |
| `POST` | `/api/orders` | Atomically create order, decrement stock, record payment | `201` (or `200` on idempotent replay) |
| `GET` | `/api/orders` | List orders (optional `?userId=` & `?status=`) | `200` |
| `GET` | `/api/orders/:orderId` | Retrieve full order details with nested user & items | `200` / `404` |
| `PUT` | `/api/orders/:orderId/cancel` | Atomically cancel order & restore stock (idempotent) | `200` / `404` |

### `GET /health`

```json
{
  "status": "ok",
  "db": "healthy"
}
```

When PostgreSQL is unavailable (`503 Service Unavailable`):

```json
{
  "status": "error",
  "db": "unhealthy"
}
```

### `GET /api/products`

```bash
curl http://localhost:8080/api/products
```

```json
[
  { "id": 1, "name": "Mechanical Keyboard", "price": 129.99, "stock": 25 },
  { "id": 5, "name": "Noise-Cancelling Headphones", "price": 249, "stock": 0 }
]
```

### `POST /api/orders`

Optional headers:
- `Idempotency-Key`: Protects client retries so duplicate requests return `200 OK` with the original `orderId`.
- `x-simulate-payment-failure: true`: Triggers a simulated payment decline (`402 Payment Required`) to verify full transaction rollback.

```bash
curl -X POST http://localhost:8080/api/orders \
  -H "Content-Type: application/json" \
  -d '{
    "userId": 1,
    "items": [{ "productId": 1, "quantity": 2 }]
  }'
```

Response (`201 Created`):

```json
{
  "orderId": 1,
  "status": "processing",
  "totalAmount": 259.98
}
```

Insufficient stock (`400 Bad Request`, full rollback):

```json
{
  "error": "INSUFFICIENT_STOCK",
  "message": "Insufficient stock for product 5 (Noise-Cancelling Headphones)",
  "details": {
    "productId": 5,
    "requested": 1,
    "available": 0
  }
}
```

### `GET /api/orders/:orderId`

```bash
curl http://localhost:8080/api/orders/1
```

Response (`200 OK`):

```json
{
  "orderId": 1,
  "status": "processing",
  "totalAmount": 259.98,
  "createdAt": "2026-12-23T15:05:00.000Z",
  "user": {
    "id": 1,
    "email": "alice@example.com"
  },
  "items": [
    {
      "productId": 1,
      "productName": "Mechanical Keyboard",
      "quantity": 2,
      "price": 129.99
    }
  ]
}
```

### `PUT /api/orders/:orderId/cancel`

```bash
curl -X PUT http://localhost:8080/api/orders/1/cancel
```

Response (`200 OK` — same response on first and repeated calls; stock restored only once):

```json
{
  "orderId": 1,
  "status": "cancelled"
}
```

## ACID Transaction Implementation

All multi-statement write workflows execute through `withTransaction()` in `src/config/database.js`:

1. **Atomicity:** Every operation in `createOrder` (user check, row locking, stock decrement, `orders` insert, `order_items` inserts, mock payment, `payments` insert) runs on the **same `pg.PoolClient`** inside `BEGIN ... COMMIT`. Any thrown error executes `ROLLBACK` before releasing the client in `finally`.
2. **Consistency:** Database constraints (`CHECK (stock >= 0)`, `CHECK (price >= 0)`, `CHECK (quantity > 0)`, foreign keys, `UNIQUE (email)`, `UNIQUE (order_id, product_id)`, `UNIQUE (idempotency_key)`) enforce valid state alongside application validation. Authoritative prices are always read from locked database rows, never from client input.
3. **Isolation:** Transactions run at PostgreSQL's `READ COMMITTED` level combined with explicit row-level locks (`SELECT ... FOR UPDATE`) on target rows (`products` for checkout, `orders` then `products` for cancellation). Concurrent transactions cannot observe uncommitted changes or race past inventory checks.
4. **Durability:** Success responses (`201`/`200`) are returned strictly **after** PostgreSQL acknowledges `COMMIT` (WAL flushed to disk). PostgreSQL data persists in the Docker named volume `postgres_data`.

## Concurrency & Deadlock Prevention

1. **Duplicate line-item aggregation:** If a request submits `[{ productId: 2, quantity: 1 }, { productId: 2, quantity: 3 }]`, validation merges it to `[{ productId: 2, quantity: 4 }]`.
2. **Deterministic lock ordering:** Product rows are always locked in ascending `product_id` order (`ORDER BY id ASC FOR UPDATE`) during both `createOrder` and `cancelOrder`, eliminating cyclic lock waits (`AB` vs `BA` deadlocks).
3. **Conditional stock update:** `UPDATE products SET stock = stock - $1 ... WHERE id = $2 AND stock >= $1` provides a second defense inside the lock.
4. **Database safety net:** `CHECK (stock >= 0)` guarantees negative stock is impossible even if a future code path bypasses service logic.
5. **Serialized cancellations:** Locking the `orders` row with `FOR UPDATE` before checking `status === 'cancelled'` ensures simultaneous cancel requests cannot double-restore inventory.

## Project Folder Structure

```text
Ecommerce-order-processing/
├── db/
│   ├── migrations/
│   │   └── 001_initial_schema.sql   # Standalone idempotent schema migration
│   ├── seeds/
│   │   ├── 001_schema.sql           # Auto-run by Postgres container on fresh volume
│   │   └── 002_seed_data.sql        # Initial users and products (incl. 0-stock item)
│   └── migrate.js                   # Node migration runner (schema_migrations table)
├── src/
│   ├── config/
│   │   ├── database.js              # pg.Pool, explicit transaction helpers, health check
│   │   └── env.js                   # Environment configuration (no hardcoded secrets)
│   ├── controllers/
│   │   ├── healthController.js
│   │   ├── orderController.js
│   │   └── productController.js
│   ├── middleware/
│   │   ├── errorHandler.js          # Centralized error & PostgreSQL code mapping
│   │   ├── requestLogger.js         # Structured request logs + correlation ID
│   │   └── validate.js              # Payload & header validation
│   ├── repositories/
│   │   ├── orderRepository.js
│   │   ├── paymentRepository.js
│   │   ├── productRepository.js
│   │   └── userRepository.js
│   ├── routes/
│   │   ├── healthRoutes.js
│   │   ├── orderRoutes.js
│   │   └── productRoutes.js
│   ├── services/
│   │   ├── orderService.js          # Transactional createOrder & idempotent cancelOrder
│   │   ├── paymentService.js        # Decoupled mock payment processor
│   │   └── productService.js
│   ├── utils/
│   │   ├── errors.js                # Operational domain error classes
│   │   ├── logger.js                # Structured JSON logger
│   │   └── money.js                 # Integer-cents arithmetic helpers
│   ├── app.js                       # Express app factory
│   └── index.js                     # HTTP server startup & graceful shutdown
├── tests/
│   ├── unit/                        # Fast tests (no DB required)
│   │   ├── money.test.js
│   │   ├── orderService.test.js
│   │   ├── paymentService.test.js
│   │   └── validation.test.js
│   └── integration/                 # Real PostgreSQL integration & concurrency tests
│       ├── api.integration.test.js
│       └── concurrency.integration.test.js
├── .dockerignore
├── .env.example
├── .gitignore
├── ARCHITECTURE.md
├── Dockerfile
├── docker-compose.yml
├── package.json
├── submission.json
└── README.md
```

## Environment Configuration

Copy `.env.example` to `.env` before running locally or when customizing credentials:

| Variable | Description | Example / Default |
|---|---|---|
| `API_PORT` | Port the HTTP API listens on | `8080` |
| `DATABASE_URL` | Full PostgreSQL connection URI (used for local runs / overrides) | `postgresql://postgres:postgres@db:5432/ecommerce` |
| `DB_HOST` | PostgreSQL hostname | `db` |
| `DB_PORT` | PostgreSQL port | `5432` |
| `DB_USER` | PostgreSQL username | `postgres` |
| `DB_PASSWORD` | PostgreSQL password (placeholder in `.env.example`) | `postgres` |
| `DB_NAME` | PostgreSQL database name | `ecommerce` |
| `PG_POOL_MAX` | Maximum pooled DB connections | `20` |
| `PG_POOL_MIN` | Minimum idle pooled DB connections | `2` |
| `PG_POOL_IDLE_TIMEOUT_MS` | Idle client eviction timeout (ms) | `30000` |
| `PG_POOL_CONN_TIMEOUT_MS` | Pool acquire timeout (ms) | `5000` |
| `PG_STATEMENT_TIMEOUT_MS` | Per-query PostgreSQL statement timeout (ms) | `15000` |
| `PAYMENT_FAIL_THRESHOLD` | Mock payment decline limit | `10000` |
| `PAYMENT_SIMULATED_DELAY_MS` | Simulated payment latency (ms) | `10` |
| `ENABLE_PAYMENT_FAILURE_SIMULATION` | Enable `x-simulate-payment-failure` header (`false` in production) | `true` |
| `LOG_LEVEL` | `debug`, `info`, `warn`, `error`, or `silent` | `info` |

> Never commit `.env` or real production credentials.

## Quick Start with Docker Compose

```bash
# Optional: create .env from template (defaults work out-of-the-box for local dev)
cp .env.example .env

# Build and start PostgreSQL + API
docker compose up --build -d

# Check container health status
docker compose ps

# Verify API health
curl http://localhost:8080/health
```

To reset the database volume and re-run initialization seeds from scratch:

```bash
docker compose down -v
docker compose up --build -d
```

## Local Development (Without Docker)

1. Start a local PostgreSQL 13+ instance and create the `ecommerce` database.
2. Copy `.env.example` to `.env` and update `DATABASE_URL` / `DB_HOST=localhost`.
3. Install dependencies and initialize schema + seed data:

```bash
npm install
npm run migrate
psql "$DATABASE_URL" -f db/seeds/002_seed_data.sql
npm run dev
```

## Testing

The test suite clearly separates **unit tests** (mocked transaction harness, no DB required) from **integration & concurrency tests** (executed against a real PostgreSQL database):

```bash
# Unit tests only (fast, no database needed)
npm run test:unit

# Real PostgreSQL integration & concurrency tests
# (requires running PostgreSQL initialized with schema & seeds)
DB_HOST=localhost DB_USER=postgres DB_PASSWORD=postgres DB_NAME=ecommerce npm run test:integration

# Run everything
npm run test:all
```

### What Is Tested

- **Unit tests (19 tests):** Integer-cents currency math, input validation & line-item aggregation/sorting, mock payment threshold & failure flags, transaction commit/rollback orchestration, idempotency replay and conflict detection (different user or different items), idempotent cancellation.
- **Integration tests (17 tests, real PostgreSQL):** Live `/health` check, seeded catalog & `submission.json` alignment, atomic order creation & DB row verification, nested `GET /api/orders/:orderId`, filtered `GET /api/orders`, duplicate `productId` aggregation, rollback on out-of-stock / partial multi-item / simulated payment failure / `PAYMENT_FAIL_THRESHOLD` exceeded, `Idempotency-Key` replay & payload-mismatch `409`, direct DB `CHECK` / FK / `UNIQUE` enforcement, correlation ID sanitization, oversized payload `413`, and malformed JSON / 400 / 404 handling.
- **Concurrency tests (5 tests, real PostgreSQL):** 10 simultaneous buyers racing for 3 units (exactly 3 succeed, 7 fail, final stock `0`), reverse-order multi-item orders (zero deadlocks), 5 simultaneous cancels (stock restored once), 5 simultaneous `Idempotency-Key` POSTs (single order created), and simultaneous order creation + cancellation on overlapping products (zero deadlocks, exact inventory conservation).

### Verified Test Summary

```text
# tests 41
# suites 6
# pass 41
# fail 0
# duration_ms 3771.3107
```

*(Note: Integration suites use `--test-concurrency=1` so test files do not mutate the same PostgreSQL tables simultaneously.)*

For deep details on transaction boundaries, lock ordering, pool tuning, and security boundaries, see [ARCHITECTURE.md](ARCHITECTURE.md).

## Error Handling Strategy

- All domain errors extend `AppError` with explicit HTTP status codes and machine-readable error codes (`VALIDATION_ERROR`, `NOT_FOUND`, `INSUFFICIENT_STOCK`, `PAYMENT_FAILED`, `CONFLICT`).
- PostgreSQL error codes are mapped cleanly (`23514` → `400`, `23505` → `409`, `23503` → `404`, `22P02` → `400`, `40P01`/`40001` → `409`).
- Malformed JSON returns `400 INVALID_JSON`; oversized payloads return `413 PAYLOAD_TOO_LARGE`.
- Unexpected `500` errors log full context privately via structured JSON logs and return a generic client-safe message.

## Design Decisions & Trade-offs

- **Pessimistic `FOR UPDATE` locking vs. optimistic retry loops:** Chosen because hot SKUs in e-commerce checkouts benefit from deterministic serialization without retry storms; paired with ascending `product_id` lock ordering to prevent deadlocks and keep lock duration minimal.
- **In-process mock payment inside transaction:** Matches the specification and avoids external HTTP calls holding database row locks open. In a production system with a real payment provider (e.g. Stripe), payment authorization/capture would move outside the DB transaction using an **outbox pattern** and webhook reconciliation.
- **Seed directory mount + standalone migration runner:** Mounting `./db/seeds` to `/docker-entrypoint-initdb.d` ensures deterministic zero-step Docker bootstrap while `db/migrations/` and `db/migrate.js` support repeatable local/CI schema migrations.
- **Single-query join for `GET /api/orders/:orderId` and batched queries for `GET /api/orders`:** Eliminates N+1 query overhead while keeping SQL readable.

## Limitations & Future Improvements

- **Authentication & Authorization:** The task specification does not require JWT/session endpoints, so endpoints accept `userId` directly. A production deployment should add authentication middleware and enforce order ownership.
- **Real Payment Integration & Outbox Pattern:** Replace the mock payment service with an asynchronous payment workflow (pending order reservation → external capture → transactional outbox / webhook confirmation).
- **Automatic Serialization/Deadlock Retries:** Add bounded exponential-backoff retry logic for transient PostgreSQL `40P01` / `40001` errors if moving to `SERIALIZABLE` isolation.
- **Pagination & Rate Limiting:** Add cursor/limit-offset pagination on `GET /api/orders` and `GET /api/products`, plus request rate limiting.
- **Observability:** Add Prometheus metrics (pool wait time, transaction duration, rollback count) and OpenTelemetry tracing.
