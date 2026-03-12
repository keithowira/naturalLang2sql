// src/config/validationPolicy.js
// Central, version-controlled policy configuration for the SQL guardrail layer.
//
// All limits are defined here — not hardcoded in validator or rewriter modules.
// Future phases can load these from a per-tenant config store, giving different
// tiers different limits (e.g. enterprise tenants get higher LIMIT caps).
//
// [FUTURE PHASE 5] — Replace DEFAULT_POLICY with per-tenant policy loader.
// [FUTURE PHASE 5] — Add allowedTables and allowedColumns from tenant's schema whitelist.

/**
 * Default validation policy applied to all queries.
 * Override individual fields by spreading: { ...DEFAULT_POLICY, maxLimit: 500 }
 */
export const DEFAULT_POLICY = Object.freeze({
  // LIMIT enforcement
  defaultLimit:     100,   // Added if LIMIT is missing
  maxLimit:         1000,  // Any LIMIT above this is clamped

  // SELECT * enforcement
  allowSelectStar:  false,

  // Subquery policy
  allowSubqueries:  false,  // Subqueries are blocked by default; enable per-tenant if needed

  // System schema policy
  blockSystemSchemas: true,

  // Statement type: only SELECT is ever allowed
  allowedStatements: ['SELECT'],
});

/**
 * Merges a partial policy override with the default policy.
 * Used by prepareSQL() to apply tenant-specific or request-specific overrides.
 *
 * @param {Partial<typeof DEFAULT_POLICY>} overrides
 * @returns {typeof DEFAULT_POLICY}
 */
export const buildPolicy = (overrides = {}) => ({
  ...DEFAULT_POLICY,
  ...overrides,
});