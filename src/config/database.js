import crypto from 'node:crypto';
import pg from 'pg';
import { env } from './env.js';
import { logger } from '../utils/logger.js';

const { Pool } = pg;

export const pool = new Pool(env.db);

pool.on('error', (err) => {
  logger.error('DB_POOL_IDLE_ERROR', {
    error_message: err.message,
    error_code: err.code,
  });
});

/**
 * Executes a single parameterized query using the shared connection pool.
 */
export async function query(text, params = []) {
  return pool.query(text, params);
}

/**
 * Actively verifies PostgreSQL connectivity using SELECT 1.
 */
export async function checkDbConnection() {
  const client = await pool.connect();
  try {
    await client.query('SELECT 1 AS ok');
    return true;
  } finally {
    client.release();
  }
}

/**
 * Acquires a dedicated pooled client and starts an explicit SQL transaction.
 */
export async function beginTransaction(isolationLevel = 'READ COMMITTED') {
  const allowedLevels = new Set([
    'READ COMMITTED',
    'REPEATABLE READ',
    'SERIALIZABLE',
  ]);
  if (!allowedLevels.has(isolationLevel)) {
    throw new Error(`Unsupported isolation level: ${isolationLevel}`);
  }

  const client = await pool.connect();
  try {
    await client.query(`BEGIN ISOLATION LEVEL ${isolationLevel}`);
    return client;
  } catch (err) {
    client.release();
    throw err;
  }
}

/**
 * Commits the active transaction and releases the client back to the pool.
 */
export async function commitTransaction(client) {
  try {
    await client.query('COMMIT');
  } finally {
    client.release();
  }
}

/**
 * Rolls back the active transaction and releases the client back to the pool.
 * Swallows secondary rollback errors so the root cause error is preserved.
 */
export async function rollbackTransaction(client, txnId = undefined) {
  try {
    await client.query('ROLLBACK');
  } catch (rollbackErr) {
    logger.error('TRANSACTION_ROLLBACK_ERROR', {
      transaction_id: txnId,
      error_message: rollbackErr.message,
    });
  } finally {
    client.release();
  }
}

/**
 * Wraps a multi-statement async workflow in a single ACID PostgreSQL transaction
 * on a dedicated pooled client. Guarantees COMMIT on success, ROLLBACK on error,
 * and client release in all cases.
 */
export async function withTransaction(work, options = {}) {
  const txnId = options.transactionId || crypto.randomUUID();
  const isolationLevel = options.isolationLevel || 'READ COMMITTED';
  const operation = options.operation || 'db_transaction';
  const startMs = Date.now();

  const client = await beginTransaction(isolationLevel);
  logger.info('TRANSACTION_START', {
    transaction_id: txnId,
    operation,
    isolation_level: isolationLevel,
  });

  let finalized = false;
  try {
    const result = await work(client, txnId);
    finalized = true;
    await commitTransaction(client);
    logger.info('TRANSACTION_COMMIT', {
      transaction_id: txnId,
      operation,
      duration_ms: Date.now() - startMs,
    });
    return result;
  } catch (err) {
    if (!finalized) {
      logger.warn('TRANSACTION_ROLLBACK', {
        transaction_id: txnId,
        operation,
        duration_ms: Date.now() - startMs,
        error_code: err.code,
        error_message: err.message,
      });
      await rollbackTransaction(client, txnId);
    } else {
      logger.error('TRANSACTION_COMMIT_ERROR', {
        transaction_id: txnId,
        operation,
        duration_ms: Date.now() - startMs,
        error_code: err.code,
        error_message: err.message,
      });
    }
    throw err;
  }
}

/**
 * Gracefully drains and closes the connection pool.
 */
export async function closePool() {
  await pool.end();
}
