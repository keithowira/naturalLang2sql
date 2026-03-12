// src/execution/executionErrors.js
// Typed error classification for the execution layer.
//
// Raw database driver errors are inconsistent across dialects:
//   pg:      err.code = '42601' (SQLSTATE), err.message = "syntax error at..."
//   mysql2:  err.errno = 1064,  err.code = 'ER_PARSE_ERROR'
//   bigquery: err.code = 400,   err.message = "Syntax error..."
//
// This module normalizes them all into a consistent ExecutionError type
// that the rest of the pipeline handles uniformly.
//
// [FUTURE PHASE 6] — Pass classified errors to observability module with type tag.

// ── Error type constants ───────────────────────────────────────────────────────
export const ERROR_TYPES = Object.freeze({
  CONNECTION:  'CONNECTION_ERROR',   // Could not reach the database
  AUTH:        'AUTH_ERROR',         // Bad credentials / insufficient permissions
  SYNTAX:      'SYNTAX_ERROR',       // Invalid SQL syntax
  TIMEOUT:     'TIMEOUT_ERROR',      // Query or connection timed out
  NOT_FOUND:   'NOT_FOUND_ERROR',    // Table, dataset, or column not found
  RESULT_SIZE: 'RESULT_SIZE_ERROR',  // Response would exceed size limits
  EXECUTION:   'EXECUTION_ERROR',    // Generic query execution failure
  CONFIG:      'CONFIG_ERROR',       // Bad connectionConfig supplied
});

/**
 * Classifies a raw driver error into a typed ExecutionError.
 *
 * @param {Error}  rawError  - The original error from the DB driver.
 * @param {string} dialect   - Dialect that threw the error.
 * @returns {ExecutionError}
 */
export const classifyError = (rawError, dialect) => {
  const msg  = (rawError?.message ?? '').toLowerCase();
  const code = String(rawError?.code ?? rawError?.errno ?? '');
  const httpStatus = rawError?.status ?? rawError?.statusCode ?? null;

  // ── Connection errors ────────────────────────────────────────────────────
  if (['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNRESET', 'EPIPE'].includes(code)) {
    return new ExecutionError(ERROR_TYPES.CONNECTION, `Cannot connect to ${dialect} database: ${rawError.message}`, true);
  }

  // ── Auth / permission errors ──────────────────────────────────────────────
  if (
    msg.includes('access denied') || msg.includes('permission denied') ||
    msg.includes('authentication failed') || msg.includes('insufficient permissions') ||
    code === '28000' || code === '28P01' || code === 'ER_ACCESS_DENIED_ERROR' ||
    httpStatus === 403
  ) {
    return new ExecutionError(ERROR_TYPES.AUTH, `Authentication or permission error on ${dialect}: ${rawError.message}`, false);
  }

  // ── Syntax errors ─────────────────────────────────────────────────────────
  if (
    msg.includes('syntax error') || msg.includes('parse error') ||
    code === '42601' || code === '42000' || code === '1064' ||
    code === 'ER_PARSE_ERROR' || code === 'ER_BAD_FIELD_ERROR' ||
    (dialect === 'bigquery' && httpStatus === 400 && msg.includes('syntax'))
  ) {
    return new ExecutionError(ERROR_TYPES.SYNTAX, `SQL syntax error on ${dialect}: ${rawError.message}`, false);
  }

  // ── Timeout errors ────────────────────────────────────────────────────────
  if (
    msg.includes('timeout') || msg.includes('timed out') || msg.includes('cancelled') ||
    code === '57014' || code === 'PROTOCOL_SEQUENCE_TIMEOUT' || code === 'ER_QUERY_INTERRUPTED'
  ) {
    return new ExecutionError(ERROR_TYPES.TIMEOUT, `Query exceeded timeout limit on ${dialect}.`, false);
  }

  // ── Not found errors ──────────────────────────────────────────────────────
  if (
    msg.includes('not found') || msg.includes('does not exist') ||
    msg.includes('unknown table') || msg.includes("doesn't exist") ||
    code === '42P01' || code === 'ER_NO_SUCH_TABLE' ||
    (dialect === 'bigquery' && httpStatus === 404)
  ) {
    return new ExecutionError(ERROR_TYPES.NOT_FOUND, `Table or resource not found on ${dialect}: ${rawError.message}`, false);
  }

  // ── Generic execution error ───────────────────────────────────────────────
  return new ExecutionError(ERROR_TYPES.EXECUTION, `Query execution failed on ${dialect}: ${rawError.message}`, false);
};

// ── ExecutionError class ───────────────────────────────────────────────────────
export class ExecutionError extends Error {
  /**
   * @param {string}  type      - One of ERROR_TYPES values.
   * @param {string}  message   - Human-readable description.
   * @param {boolean} retryable - Whether a retry might succeed.
   */
  constructor(type, message, retryable = false) {
    super(message);
    this.name    = 'ExecutionError';
    this.type    = type;
    this.retryable = retryable;
  }
}

/**
 * @typedef {Object} ExecutionError
 * @property {string}  name      - Always 'ExecutionError'
 * @property {string}  type      - One of ERROR_TYPES values
 * @property {string}  message   - Human-readable description
 * @property {boolean} retryable - True if a retry attempt is appropriate
 */