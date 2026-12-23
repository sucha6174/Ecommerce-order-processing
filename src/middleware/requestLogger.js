import crypto from 'node:crypto';
import { logger } from '../utils/logger.js';

export function requestLogger(req, res, next) {
  const correlationId =
    req.header('x-correlation-id') ||
    req.header('x-request-id') ||
    crypto.randomUUID();

  req.correlationId = correlationId;
  res.setHeader('x-correlation-id', correlationId);

  const startedAt = Date.now();

  res.on('finish', () => {
    logger.info('HTTP_REQUEST', {
      correlation_id: correlationId,
      method: req.method,
      path: req.originalUrl,
      status_code: res.statusCode,
      duration_ms: Date.now() - startedAt,
    });
  });

  next();
}
