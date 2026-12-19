import dotenv from 'dotenv';

dotenv.config({ quiet: true });

function parseInteger(raw, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER, name }) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return fallback;
  }
  const num = Number(raw);
  if (!Number.isInteger(num) || num < min || num > max) {
    throw new Error(`Invalid integer configuration for ${name}`);
  }
  return num;
}

function parseOrigins(raw) {
  if (!raw || !String(raw).trim()) return [];
  return String(raw)
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

export function loadConfig(env = process.env) {
  const nodeEnv = (env.NODE_ENV || 'development').trim();
  const host = (env.HOST || '0.0.0.0').trim();
  const port = parseInteger(env.PORT, 3000, { min: 1, max: 65535, name: 'PORT' });
  const publicBaseUrl = (env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');

  const databaseUrl = (env.DATABASE_URL || '').trim();
  const pgHost = (env.PGHOST || '').trim();
  const pgPort = parseInteger(env.PGPORT, 5432, { min: 1, max: 65535, name: 'PGPORT' });
  const pgDatabase = (env.PGDATABASE || 'postgres').trim();
  const pgUser = (env.PGUSER || '').trim();
  const pgPassword = env.PGPASSWORD || '';

  const sslMode = (env.PGSSLMODE || 'require').trim().toLowerCase();
  const sslRejectUnauthorized = String(env.PGSSL_REJECT_UNAUTHORIZED || 'false').toLowerCase() === 'true';
  const sslCaPath = (env.PGSSL_CA_PATH || '').trim();

  const isConfigured = Boolean(databaseUrl) || Boolean(pgHost && pgUser && pgDatabase);

  return Object.freeze({
    nodeEnv,
    isProduction: nodeEnv === 'production',
    isTest: nodeEnv === 'test',
    host,
    port,
    publicBaseUrl,
    corsOrigins: parseOrigins(env.CORS_ORIGINS),
    db: Object.freeze({
      isConfigured,
      databaseUrl,
      host: pgHost,
      port: pgPort,
      database: pgDatabase,
      user: pgUser,
      password: pgPassword,
      sslMode,
      sslRejectUnauthorized,
      sslCaPath,
      poolMax: parseInteger(env.PGPOOL_MAX, 10, { min: 1, max: 100, name: 'PGPOOL_MAX' }),
      idleTimeoutMillis: parseInteger(env.PGPOOL_IDLE_TIMEOUT_MS, 30000, {
        min: 1000,
        max: 300000,
        name: 'PGPOOL_IDLE_TIMEOUT_MS',
      }),
      connectionTimeoutMillis: parseInteger(env.PGPOOL_CONN_TIMEOUT_MS, 50000, {
        min: 500,
        max: 60000,
        name: 'PGPOOL_CONN_TIMEOUT_MS',
      }),
    }),
  });
}

export const config = loadConfig(process.env);
