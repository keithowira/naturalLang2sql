// src/execution/connectionPool.js
// Manages database connection pools across adapters.
//
// WHY A SHARED POOL MANAGER?
// Creating a new connection per query is expensive (TCP handshake + auth = 50-200ms).
// Pools are keyed by a stable hash of (dialect + connection config), so the same
// tenant+database combination reuses an existing pool across requests.
//
// LIFECYCLE:
//   - Pools are created lazily on first use.
//   - Idle connections are released after idleTimeoutMs.
//   - On process shutdown, drainAll() closes every open pool gracefully.
//
// MULTI-TENANCY NOTE:
//   Pool keys include the connection config hash (host + database + user).
//   Different tenants with different credentials always get different pools.
//   There is no cross-tenant connection sharing.
//
// [FUTURE PHASE 5] — Pool key must include tenantId as a mandatory prefix
//                    to make the isolation contract explicit and auditable.
// [FUTURE PHASE 6] — Emit pool metrics (size, idle, waiting) to Prometheus here.

import { DEFAULT_EXECUTION_CONFIG } from '../config/executionConfig.js';
import { ExecutionError, ERROR_TYPES } from './executionErrors.js';

// Module-level pool registry — lives for the lifetime of the process.
// Maps poolKey → { pool, dialect, createdAt }
const poolRegistry = new Map();

/**
 * Gets or creates a MySQL2 connection pool for the given config.
 * Lazy import: mysql2 is only loaded if a MySQL connection is requested.
 *
 * @param {Object} connectionConfig
 * @param {Object} executionConfig
 * @returns {Promise<import('mysql2/promise').Pool>}
 */
export const getMysqlPool = async (connectionConfig, executionConfig = DEFAULT_EXECUTION_CONFIG) => {
  const key = buildPoolKey('mysql', connectionConfig);

  if (poolRegistry.has(key)) return poolRegistry.get(key).pool;

  let mysql;
  try {
    mysql = await import('mysql2/promise');
  } catch {
    throw new ExecutionError(ERROR_TYPES.CONFIG, 'mysql2 package is not installed. Run: npm install mysql2');
  }

  validateRequiredFields(connectionConfig, ['host', 'database', 'user', 'password'], 'MySQL');

  const pool = mysql.default.createPool({
    host:              connectionConfig.host,
    port:              connectionConfig.port ?? 3306,
    database:          connectionConfig.database,
    user:              connectionConfig.user,
    password:          connectionConfig.password,
    ssl:               connectionConfig.ssl ?? undefined,
    connectionLimit:   executionConfig.pool.max,
    idleTimeout:       executionConfig.pool.idleTimeoutMs,
    connectTimeout:    executionConfig.pool.acquireTimeoutMs,
    // Timeout enforced at query level via per-query SET statement_timeout
    waitForConnections: true,
    timezone:          'Z',  // Always UTC
  });

  poolRegistry.set(key, { pool, dialect: 'mysql', createdAt: Date.now() });
  return pool;
};

/**
 * Gets or creates a pg connection pool for the given config.
 *
 * @param {Object} connectionConfig
 * @param {Object} executionConfig
 * @returns {Promise<import('pg').Pool>}
 */
export const getPostgresPool = async (connectionConfig, executionConfig = DEFAULT_EXECUTION_CONFIG) => {
  const key = buildPoolKey('postgres', connectionConfig);

  if (poolRegistry.has(key)) return poolRegistry.get(key).pool;

  let pg;
  try {
    pg = await import('pg');
  } catch {
    throw new ExecutionError(ERROR_TYPES.CONFIG, 'pg package is not installed. Run: npm install pg');
  }

  validateRequiredFields(connectionConfig, ['host', 'database', 'user', 'password'], 'PostgreSQL');

  const { Pool } = pg.default ?? pg;
  const pool = new Pool({
    host:              connectionConfig.host,
    port:              connectionConfig.port ?? 5432,
    database:          connectionConfig.database,
    user:              connectionConfig.user,
    password:          connectionConfig.password,
    ssl:               connectionConfig.ssl ?? undefined,
    min:               executionConfig.pool.min,
    max:               executionConfig.pool.max,
    idleTimeoutMillis: executionConfig.pool.idleTimeoutMs,
    connectionTimeoutMillis: executionConfig.pool.acquireTimeoutMs,
  });

  // Log pool errors — uncaught pool errors crash the process if unhandled
  pool.on('error', (err) => {
    console.error(`[PostgreSQL pool error] ${err.message}`);
  });

  poolRegistry.set(key, { pool, dialect: 'postgres', createdAt: Date.now() });
  return pool;
};

/**
 * Creates a BigQuery client instance.
 * BQ uses HTTP/gRPC under the hood — no persistent connection pool needed.
 * We cache the client instance to avoid repeated credential loading.
 *
 * @param {Object} connectionConfig
 * @returns {Promise<import('@google-cloud/bigquery').BigQuery>}
 */
export const getBigQueryClient = async (connectionConfig) => {
  const key = buildPoolKey('bigquery', connectionConfig);

  if (poolRegistry.has(key)) return poolRegistry.get(key).pool; // pool = client here

  let BigQueryLib;
  try {
    BigQueryLib = await import('@google-cloud/bigquery');
  } catch {
    throw new ExecutionError(ERROR_TYPES.CONFIG, '@google-cloud/bigquery is not installed. Run: npm install @google-cloud/bigquery');
  }

  validateRequiredFields(connectionConfig, ['projectId'], 'BigQuery');

  const { BigQuery } = BigQueryLib;
  const client = new BigQuery({
    projectId:   connectionConfig.projectId,
    // Accepts either keyFilename (path to service account JSON) or credentials (object)
    ...(connectionConfig.keyFilename   ? { keyFilename:   connectionConfig.keyFilename }   : {}),
    ...(connectionConfig.credentials   ? { credentials:   connectionConfig.credentials }   : {}),
    // If neither is set, uses Application Default Credentials (ADC)
  });

  poolRegistry.set(key, { pool: client, dialect: 'bigquery', createdAt: Date.now() });
  return client;
};

/**
 * Gracefully closes all open connection pools.
 * Call on process SIGTERM / SIGINT to prevent connection leaks.
 */
export const drainAll = async () => {
  const closers = [];
  for (const [key, { pool, dialect }] of poolRegistry.entries()) {
    try {
      if (typeof pool.end === 'function') closers.push(pool.end());     // pg
      else if (typeof pool.destroy === 'function') closers.push(pool.destroy()); // mysql2 (graceful: pool.end())
    } catch (err) {
      console.error(`[drainAll] Error closing pool ${key}: ${err.message}`);
    }
  }
  await Promise.allSettled(closers);
  poolRegistry.clear();
};

// Process-level graceful shutdown hooks
// [FUTURE PHASE 6] — Replace console.log with structured logger
process.once('SIGTERM', () => drainAll().catch(console.error));
process.once('SIGINT',  () => drainAll().catch(console.error));

// ── Pool key builder ───────────────────────────────────────────────────────────
// Must produce the same key for the same config, different key for different configs.
// Credentials (password, keyFilename) are NOT included in the key for security —
// they're embedded in the pool object itself.
const buildPoolKey = (dialect, config) => {
  const { host, port, database, user, projectId, dataset, location } = config;
  return [dialect, projectId ?? host ?? '', port ?? '', database ?? dataset ?? '', user ?? '', location ?? ''].join('::');
};

// ── Validation helper ─────────────────────────────────────────────────────────
const validateRequiredFields = (config, fields, label) => {
  const missing = fields.filter((f) => !config[f]);
  if (missing.length > 0) {
    throw new ExecutionError(
      ERROR_TYPES.CONFIG,
      `${label} connectionConfig is missing required fields: ${missing.join(', ')}`
    );
  }
};