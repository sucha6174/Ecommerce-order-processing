import dotenv from 'dotenv';

dotenv.config();

function toNonNegativeInt(value, fallback, name) {
  if (value === undefined || value === '') return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`Invalid numeric environment variable ${name}: "${value}"`);
  }
  return parsed;
}

function toPositiveInt(value, fallback, name) {
  const parsed = toNonNegativeInt(value, fallback, name);
  if (parsed <= 0) {
    throw new Error(`Environment variable ${name} must be a positive integer, got "${value}"`);
  }
  return parsed;
}

function toBoolean(value, fallback) {
  if (value === undefined || value === '') return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') return true;
  if (normalized === 'false' || normalized === '0') return false;
  return fallback;
}

function buildDatabaseConfig() {
  const poolConfig = {
    max: toPositiveInt(process.env.PG_POOL_MAX, 20, 'PG_POOL_MAX'),
    min: toNonNegativeInt(process.env.PG_POOL_MIN, 0, 'PG_POOL_MIN'),
    idleTimeoutMillis: toNonNegativeInt(
      process.env.PG_POOL_IDLE_TIMEOUT_MS,
      30000,
      'PG_POOL_IDLE_TIMEOUT_MS'
    ),
    connectionTimeoutMillis: toPositiveInt(
      process.env.PG_POOL_CONN_TIMEOUT_MS,
      5000,
      'PG_POOL_CONN_TIMEOUT_MS'
    ),
    statement_timeout: toNonNegativeInt(
      process.env.PG_STATEMENT_TIMEOUT_MS,
      15000,
      'PG_STATEMENT_TIMEOUT_MS'
    ),
  };

  if (process.env.DATABASE_URL) {
    return {
      connectionString: process.env.DATABASE_URL,
      ...poolConfig,
    };
  }

  return {
    host: process.env.DB_HOST || 'localhost',
    port: toPositiveInt(process.env.DB_PORT, 5432, 'DB_PORT'),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ...poolConfig,
  };
}

export const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  apiPort: toPositiveInt(process.env.API_PORT || process.env.PORT, 8080, 'API_PORT'),
  logLevel: (process.env.LOG_LEVEL || 'info').toLowerCase(),
  db: buildDatabaseConfig(),
  payment: {
    failThreshold: toNonNegativeInt(
      process.env.PAYMENT_FAIL_THRESHOLD,
      10000,
      'PAYMENT_FAIL_THRESHOLD'
    ),
    simulatedDelayMs: toNonNegativeInt(
      process.env.PAYMENT_SIMULATED_DELAY_MS,
      10,
      'PAYMENT_SIMULATED_DELAY_MS'
    ),
    enableFailureSimulationHeader: toBoolean(
      process.env.ENABLE_PAYMENT_FAILURE_SIMULATION,
      true
    ),
  },
};
