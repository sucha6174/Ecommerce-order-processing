import { checkDbConnection } from '../config/database.js';
import { logger } from '../utils/logger.js';

export async function getHealth(req, res) {
  try {
    await checkDbConnection();
    return res.status(200).json({
      status: 'ok',
      db: 'healthy',
    });
  } catch (err) {
    logger.error('HEALTH_CHECK_FAILED', {
      correlation_id: req.correlationId,
      error_message: err.message,
      error_code: err.code,
    });
    return res.status(503).json({
      status: 'error',
      db: 'unhealthy',
    });
  }
}
