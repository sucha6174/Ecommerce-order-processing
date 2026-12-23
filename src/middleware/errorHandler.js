import { AppError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

function mapPostgresError(err) {
  switch (err.code) {
    case '23514': // check_violation (e.g. CHECK (stock >= 0))
      return {
        statusCode: 400,
        code: 'CONSTRAINT_VIOLATION',
        message: 'Operation violates a database integrity constraint',
      };
    case '23505': // unique_violation
      return {
        statusCode: 409,
        code: 'DUPLICATE_RESOURCE',
        message: 'A record with the same unique identifier already exists',
      };
    case '23503': // foreign_key_violation
      return {
        statusCode: 404,
        code: 'REFERENCE_NOT_FOUND',
        message: 'Referenced record does not exist',
      };
    case '22P02': // invalid_text_representation
      return {
        statusCode: 400,
        code: 'INVALID_INPUT',
        message: 'Invalid identifier or value syntax',
      };
    case '40P01': // deadlock_detected
    case '40001': // serialization_failure
      return {
        statusCode: 409,
        code: 'TRANSACTION_CONFLICT',
        message: 'Concurrent transaction conflict; please retry the request',
      };
    default:
      return null;
  }
}

export function notFoundHandler(req, res) {
  res.status(404).json({
    error: 'NOT_FOUND',
    message: `Route ${req.method} ${req.originalUrl.split('?')[0]} not found`,
  });
}

export function errorHandler(err, req, res, next) {
  if (res.headersSent) {
    return next(err);
  }
  // Handle malformed JSON body from express.json()
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({
      error: 'INVALID_JSON',
      message: 'Malformed JSON request body',
    });
  }

  // Handle payload too large
  if (err.type === 'entity.too.large') {
    return res.status(413).json({
      error: 'PAYLOAD_TOO_LARGE',
      message: 'Request payload exceeds allowed limit',
    });
  }

  // Operational domain errors
  if (err instanceof AppError) {
    const body = {
      error: err.code,
      message: err.message,
    };
    if (err.details !== undefined) {
      body.details = err.details;
    }
    return res.status(err.statusCode).json(body);
  }

  // Known PostgreSQL error codes
  const pgMapped = err.code ? mapPostgresError(err) : null;
  if (pgMapped) {
    logger.warn('DB_ERROR_MAPPED', {
      correlation_id: req.correlationId,
      pg_code: err.code,
      mapped_code: pgMapped.code,
      constraint: err.constraint,
    });
    return res.status(pgMapped.statusCode).json({
      error: pgMapped.code,
      message: pgMapped.message,
    });
  }

  // Unexpected internal error - log details privately, return generic message
  logger.error('UNHANDLED_ERROR', {
    correlation_id: req.correlationId,
    error_message: err.message,
    error_code: err.code,
    stack: err.stack,
  });

  return res.status(500).json({
    error: 'INTERNAL_SERVER_ERROR',
    message: 'An unexpected internal error occurred',
  });
}
