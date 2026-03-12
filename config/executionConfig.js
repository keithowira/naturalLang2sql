// src/config/executionConfig.js
// Central configuration for the Phase 3 execution layer.
// All timeout, pool, and result-size limits live here — not scattered in adapters.
//
// [FUTURE PHASE 5] — Replace DEFAULT_EXECUTION_CONFIG with per-tenant config loader.
//                    Tenants on higher tiers get longer timeouts and larger result caps.
// [FUTURE PHASE 7] — Add cache TTL settings here for query result caching.

export const DEFAULT_EXECUTION_CONFIG = Object.freeze({
  // ── Query timeouts (milliseconds) ────────────────────────────────────────
  // Applied as a hard wall-clock limit around the full adapter execute() call.
  // The adapter also sets dialect-native timeouts where the DB supports them.
  timeoutMs: 30_000,         // 30 seconds — default for all dialects

  // ── Result size limits ────────────────────────────────────────────────────
  maxRows: 10_000,           // Hard cap on rows returned to the caller
  maxResponseBytes: 10_000_000, // 10 MB serialized response cap

  // ── Connection pool settings ──────────────────────────────────────────────
  pool: {
    min:            1,
    max:            10,
    idleTimeoutMs:  60_000,   // Release idle connections after 60s
    acquireTimeoutMs: 10_000, // Fail-fast if no connection available in 10s
  },
});

/**
 * Merges caller-supplied overrides with the default execution config.
 * Used by executeQuery() to apply per-request or per-tenant settings.
 *
 * @param {Partial<typeof DEFAULT_EXECUTION_CONFIG>} overrides
 * @returns {typeof DEFAULT_EXECUTION_CONFIG}
 */
export const buildExecutionConfig = (overrides = {}) => ({
  ...DEFAULT_EXECUTION_CONFIG,
  ...overrides,
  pool: {
    ...DEFAULT_EXECUTION_CONFIG.pool,
    ...(overrides.pool ?? {}),
  },
});