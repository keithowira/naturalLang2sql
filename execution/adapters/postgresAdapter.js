// src/execution/adapters/postgresAdapter.js
// Query execution adapter for PostgreSQL.
//
// CONNECTION MODEL:
//   Uses the 'pg' driver with a connection pool managed by connectionPool.js.
//   Each unique (host + database + user) combination gets its own pool.
//
// TIMEOUT STRATEGY:
//   PostgreSQL supports statement_timeout at the session level.
//   We SET LOCAL statement_timeout before executing the query so the DB
//   itself enforces the limit — this catches runaway queries even if
//   our Node.js process is blocked. The outer Promise.race in the engine
//   provides a second layer.
//
// EXPECTED connectionConfig shape:
//   {
//     host:     string,    // Database host — required
//     port?:    number,    // Default: 5432
//     database: string,    // Database name — required
//     user:     string,    // DB username — required
//     password: string,    // DB password — required
//     ssl?:     object,    // e.g. { rejectUnauthorized: false } for self-signed certs
//   }
//
// [FUTURE PHASE 5] — Inject SET LOCAL row_security = on and SET LOCAL app.tenant_id
//                    before query execution for row-level security enforcement.
// [FUTURE PHASE 6] — Capture pg query plan (EXPLAIN) for cost estimation.

import { getPostgresPool } from '../connectionPool.js';
import { normalizePostgresResult } from '../resultNormalizer.js';
import { classifyError, ExecutionError } from '../executionErrors.js';
import { DEFAULT_EXECUTION_CONFIG } from '../../config/executionConfig.js';

/**
 * Executes a validated SQL query against PostgreSQL.
 *
 * @param {string} sql                - Validated SQL from prepareSQL().
 * @param {Object} connectionConfig   - PostgreSQL connection configuration.
 * @param {Object} [executionConfig]  - Execution settings (timeout, maxRows).
 *
 * @returns {Promise<NormalizedResult>}
 * @throws {ExecutionError} On any query failure after classification.
 */
export const execute = async (sql, connectionConfig, executionConfig = DEFAULT_EXECUTION_CONFIG) => {
  const startTime = Date.now();

  let pool;
  try {
    pool = await getPostgresPool(connectionConfig, executionConfig);
  } catch (err) {
    throw err instanceof ExecutionError ? err : classifyError(err, 'postgres');
  }

  // Acquire a client from the pool — this can throw if pool is exhausted
  let client;
  try {
    client = await pool.connect();
  } catch (err) {
    throw classifyError(err, 'postgres');
  }

  try {
    // ── Set session-level statement timeout ─────────────────────────────────
    // SET LOCAL scopes to the current transaction/session only.
    // This ensures the DB enforces the timeout even if Node.js is busy.
    await client.query(`SET LOCAL statement_timeout = ${executionConfig.timeoutMs}`);

    // ── Execute the query ───────────────────────────────────────────────────
    const result = await client.query({ text: sql, rowMode: 'object' });

    const execMs = Date.now() - startTime;

    return normalizePostgresResult(
      result.fields,
      result.rows,
      execMs,
      executionConfig.maxRows
    );

  } catch (err) {
    if (err instanceof ExecutionError) throw err;
    throw classifyError(err, 'postgres');
  } finally {
    // Always release back to pool — never leave a connection checked out
    client.release();
  }
};