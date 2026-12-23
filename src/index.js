import { env } from './config/env.js';
import { closePool, checkDbConnection } from './config/database.js';
import { createApp } from './app.js';
import { logger } from './utils/logger.js';

const app = createApp();

let server;

async function startServer() {
  try {
    await checkDbConnection();
    logger.info('DB_CONNECTED');
  } catch (err) {
    logger.warn('DB_INITIAL_CHECK_FAILED', {
      error_message: err.message,
      error_code: err.code,
    });
  }

  server = app.listen(env.apiPort, '0.0.0.0', () => {
    logger.info('SERVER_STARTED', {
      port: env.apiPort,
      node_env: env.nodeEnv,
    });
  });
}

async function shutdown(signal) {
  logger.info('SERVER_SHUTDOWN_START', { signal });

  const closeHttp = () =>
    new Promise((resolve) => {
      if (!server) return resolve();
      server.close(() => resolve());
    });

  try {
    await closeHttp();
    await closePool();
    logger.info('SERVER_SHUTDOWN_COMPLETE', { signal });
    process.exit(0);
  } catch (err) {
    logger.error('SERVER_SHUTDOWN_ERROR', {
      signal,
      error_message: err.message,
    });
    process.exit(1);
  }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

startServer();
