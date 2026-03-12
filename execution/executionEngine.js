// src/execution/executionEngine.js
// Phase 3 public API — the query execution orchestrator.
//
// executeQuery() sits at the end of the pipeline:
//
//   generateSQL()  →  prepareSQL()  →  executeQuery()
//
// It never throws for query failures — all outcomes are returned as a
// structured ExecuteResult with success: true|false. Only configuration
// errors (missing required fields, unregistered dialect) throw, because
// those represent programmer mistakes, not runtime query outcomes.
//
// Execution pipeline per request:
//   1. Build execution config (defaults + caller overrides)
//   2. Look up the adapter for the requested dialect
//   3. Wrap adapter.execute() in a wall-clock timeout race
//   4. Normalize result / classify error
//   5. Return structured ExecuteResult
//
// [FUTURE PHASE 4] — Extract _bytesProcessed from result for cost estimation.
// [FUTURE PHASE 5] — Accept tenantId; load tenant-specific connectionConfig from Vault.
// [FUTURE PHASE 6] — Emit structured execution event to observability module.
// [FUTURE PHASE 7] — Check query result cache before executing; write to cache after.

import { getAdapter } from './adapterRegistry.js';
import { classifyError, ExecutionError, ERROR_TYPES } from './executionErrors.js';
import { buildExecutionConfig } from '../config/executionConfig.js';

/**
 * Executes a validated SQL query against the target database.
 *
 * @param {Object} params
 * @param {string} params.sql              - Validated SQL from prepareSQL(). Must be non-empty.
 * @param {string} params.dialect          - Target DB dialect: 'bigquery' | 'mysql' | 'postgres'.
 * @param {Object} params.connectionConfig - Database connection credentials and settings.
 * @param {Object} [params.executionConfig] - Optional overrides for timeout, maxRows, pool settings.
 *
 * @returns {Promise<ExecuteResult>}
 *
 * @example
 * const result = await executeQuery({
 *   sql: 'SELECT sector_name, SUM(downtime_minutes) AS total FROM sector_downtime LIMIT 5',
 *   dialect: 'bigquery',
 *   connectionConfig: { projectId: 'my-project', dataset: 'analytics', keyFilename: '/sa.json' }
 * });
 *
 * // Success:
 * // {
 * //   success: true,
 * //   data: {
 * //     columns: ['sector_name', 'total'],
 * //     rows: [['Sector A', 120], ['Sector B', 95]],
 * //     rowCount: 2,
 * //     executionTimeMs: 312
 * //   }
 * // }
 *
 * // Failure:
 * // { success: false, error: 'TIMEOUT_ERROR', details: 'Query exceeded timeout limit...' }
 */
export const executeQuery = async ({
  sql,
  dialect,
  connectionConfig,
  executionConfig: configOverrides = {},
}) => {
  // ── Input guard ────────────────────────────────────────────────────────────
  // These are programmer errors — throw rather than returning success:false,
  // because they indicate the caller hasn't properly integrated with Phase 2.
  if (!sql || sql.trim() === '') {
    throw new Error('executeQuery() received empty SQL. Ensure prepareSQL() returned valid:true before calling executeQuery().');
  }
  if (!connectionConfig || typeof connectionConfig !== 'object') {
    throw new Error('executeQuery() requires a connectionConfig object.');
  }

  // ── Build config ───────────────────────────────────────────────────────────
  const execConfig = buildExecutionConfig(configOverrides);

  // ── Resolve adapter ────────────────────────────────────────────────────────
  // getAdapter throws ExecutionError(CONFIG) for unknown dialects
  let adapter;
  try {
    adapter = getAdapter(dialect);
  } catch (err) {
    return buildFailureResult(err);
  }

  // ── Execute with wall-clock timeout ───────────────────────────────────────
  // Two layers of timeout:
  //   1. Native DB timeout (SET statement_timeout, jobTimeoutMs, MAX_EXECUTION_TIME)
  //      — enforced inside each adapter.
  //   2. Promise.race here — fires if the adapter call itself hangs (network stall,
  //      driver bug, etc.) and the DB-native timeout doesn't fire in time.
  try {
    const result = await withTimeout(
      adapter.execute(sql, connectionConfig, execConfig),
      execConfig.timeoutMs,
      dialect
    );

    // ── Strip internal fields before returning ─────────────────────────────
    // _jobId and _bytesProcessed are for Phase 4 — not part of the public result yet.
    const { _jobId, _bytesProcessed, ...publicData } = result;

    // [FUTURE PHASE 4] — Pass _bytesProcessed to cost estimator here.
    // [FUTURE PHASE 6] — Log _jobId to audit trail here.

    return {
      success: true,
      data:    publicData,
    };

  } catch (err) {
    // Classify raw driver errors that escaped the adapter's own try/catch
    const classified = err instanceof ExecutionError
      ? err
      : classifyError(err, dialect);

    return buildFailureResult(classified);
  }
};

// ── Wall-clock timeout wrapper ─────────────────────────────────────────────────
const withTimeout = (promise, timeoutMs, label) =>
  Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(
        () => reject(new ExecutionError(ERROR_TYPES.TIMEOUT, `${label} query timed out after ${timeoutMs}ms.`, false)),
        timeoutMs
      )
    ),
  ]);

// ── Result constructors ────────────────────────────────────────────────────────
const buildFailureResult = (err) => ({
  success: false,
  error:   err.type ?? ERROR_TYPES.EXECUTION,
  details: err.message,
  retryable: err.retryable ?? false,
});

/**
 * @typedef {Object} ExecuteResult
 * @property {boolean}          success   - True on successful execution.
 * @property {NormalizedResult} [data]    - Query result (only on success).
 * @property {string}           [error]   - Error type from ERROR_TYPES (only on failure).
 * @property {string}           [details] - Human-readable failure message (only on failure).
 * @property {boolean}          [retryable] - True if a retry might succeed (only on failure).
 */