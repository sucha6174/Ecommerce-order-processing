import dotenv from 'dotenv';

dotenv.config();

function toPositiveInt(value, fallback) {
  if (value === undefined || value === '') return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`Invalid numeric environment variable value: "${value}"`);
  }
  return parsed;
}

function buildDatabaseConfig() {
  const poolConfig = {
    max: toPositiveInt(process.env.PG_POOL_MAX, 20),
    min: toPositiveInt(process.env.PG_POOL_MIN, 0),
    idleTimeoutMillis: toPositiveInt(process.env.PG_POOL_IDLE_TIMEOUT_MS, 30000),
    connectionTimeoutMillis: toPositiveInt(process.env.PG_POOL_CONN_TIMEOUT_MS, 5000),
  };

  if (process.env.DATABASE_URL) {
    return {
      connectionString: process.env.DATABASE_URL,
      ...poolConfig,
    };
  }

  return {
    host: process.env.DB_HOST || 'localhost',
    port: toPositiveInt(process.env.DB_PORT, 5432),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ...poolConfig,
  };
}

export const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  apiPort: toPositiveInt(process.env.API_PORT || process.env.PORT, 8080),
  logLevel: (process.env.LOG_LEVEL || 'info').toLowerCase(),
  db: buildDatabaseConfig(),
  payment: {
    failThreshold: toPositiveInt(process.env.PAYMENT_FAIL_THRESHOLD, 10000),
    simulatedDelayMs: toPositiveInt(process.env.PAYMENT_SIMULATED_DELAY_MS, 10),
  },
};
