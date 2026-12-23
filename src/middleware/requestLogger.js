import crypto from 'node:crypto';
import { logger } from '../utils/logger.js';

const SAFE_CORRELATION_ID = /^[A-Za-z0-9._:-]{1,128}$/;

function resolveCorrelationId(req) {
  const incoming = req.header('x-correlation-id') || req.header('x-request-id');
  if (incoming && SAFE_CORRELATION_ID.test(incoming.trim())) {
    return incoming.trim();
  }
  return crypto.randomUUID();
}

export function requestLogger(req, res, next) {
  const correlationId = resolveCorrelationId(req);

  req.correlationId = correlationId;
  res.setHeader('x-correlation-id', correlationId);

  const startedAt = Date.now();

  res.on('finish', () => {
    logger.info('HTTP_REQUEST', {
      correlation_id: correlationId,
      method: req.method,
      path: req.originalUrl.split('?')[0],
      status_code: res.statusCode,
      duration_ms: Date.now() - startedAt,
    });
  });

  next();
}
