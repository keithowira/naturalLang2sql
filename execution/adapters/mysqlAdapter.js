// src/execution/adapters/mysqlAdapter.js
// Query execution adapter for MySQL (and MySQL-compatible engines like MariaDB, PlanetScale).
//
// CONNECTION MODEL:
//   Uses mysql2/promise with a connection pool managed by connectionPool.js.
//   mysql2 is chosen over the legacy mysql package for native Promise support
//   and significantly better performance on large result sets.
//
// TIMEOUT STRATEGY:
//   MySQL supports max_statement_time (MySQL 5.7.8+) and MAX_EXECUTION_TIME hint.
//   We use the query-level hint: SELECT /*+ MAX_EXECUTION_TIME(ms) */ ...
//   This is injected non-destructively by prependMaxExecutionTime().
//   The outer Promise.race in the engine provides a second layer.
//
// EXPECTED connectionConfig shape:
//   {
//     host:     string,    // Database host — required
//     port?:    number,    // Default: 3306
//     database: string,    // Database name — required
//     user:     string,    // DB username — required
//     password: string,    // DB password — required
//     ssl?:     object,    // SSL options
//   }
//
// [FUTURE PHASE 5] — Add SET @tenant_id = ? before query for application-level
//                    row security (usable with MySQL views/triggers).
// [FUTURE PHASE 6] — EXPLAIN ANALYZE support for query cost estimation.

import { getMysqlPool } from '../connectionPool.js';
import { normalizeMysqlResult } from '../resultNormalizer.js';
import { classifyError, ExecutionError } from '../executionErrors.js';
import { DEFAULT_EXECUTION_CONFIG } from '../../config/executionConfig.js';

/**
 * Executes a validated SQL query against MySQL.
 *
 * @param {string} sql                - Validated SQL from prepareSQL().
 * @param {Object} connectionConfig   - MySQL connection configuration.
 * @param {Object} [executionConfig]  - Execution settings (timeout, maxRows).
 *
 * @returns {Promise<NormalizedResult>}
 * @throws {ExecutionError} On any query failure after classification.
 */
export const execute = async (sql, connectionConfig, executionConfig = DEFAULT_EXECUTION_CONFIG) => {
  const startTime = Date.now();

  let pool;
  try {
    pool = await getMysqlPool(connectionConfig, executionConfig);
  } catch (err) {
    throw err instanceof ExecutionError ? err : classifyError(err, 'mysql');
  }

  // Inject MAX_EXECUTION_TIME hint into the SELECT statement.
  // This is a MySQL optimizer hint — harmless if the server version doesn't support it.
  const timedSql = prependMaxExecutionTime(sql, executionConfig.timeoutMs);

  try {
    // mysql2 pool.execute() uses prepared statements (safer, better performance)
    // Returns [rows, fields] — we need both for normalization
    const [rows, fields] = await pool.execute(timedSql);

    const execMs = Date.now() - startTime;

    return normalizeMysqlResult(fields, rows, execMs, executionConfig.maxRows);

  } catch (err) {
    if (err instanceof ExecutionError) throw err;
    throw classifyError(err, 'mysql');
  }
};

// ── Timeout hint injection ────────────────────────────────────────────────────
// Injects /* MAX_EXECUTION_TIME(N) */ after SELECT keyword.
// Only modifies SELECT statements (all validated SQL is SELECT-only by Phase 2).
// Does not modify if hint is already present.
const prependMaxExecutionTime = (sql, timeoutMs) => {
  if (/\/\*\+\s*MAX_EXECUTION_TIME/.test(sql)) return sql; // already has hint
  return sql.replace(/^\s*SELECT\b/i, `SELECT /*+ MAX_EXECUTION_TIME(${timeoutMs}) */`);
};