// src/execution/adapterRegistry.js
// Pluggable adapter registry.
//
// Adding support for a new database engine is a two-step operation:
//   1. Create src/execution/adapters/myNewAdapter.js implementing execute()
//   2. Register it here: registerAdapter('mynewdialect', myNewAdapter)
//
// Nothing else in the codebase needs to change.
//
// All adapters must implement the same interface:
//   execute(sql: string, connectionConfig: object, executionConfig: object)
//     → Promise<NormalizedResult>
//
// [FUTURE PHASE 5] — Adapter selection can be tenant-driven (some tenants may
//                    only have access to specific adapters). Add tenant policy
//                    check here before returning the adapter.

import * as bigqueryAdapter from './adapters/bigqueryAdapter.js';
import * as mysqlAdapter    from './adapters/mysqlAdapter.js';
import * as postgresAdapter from './adapters/postgresAdapter.js';
import { ExecutionError, ERROR_TYPES } from './executionErrors.js';

// ── Built-in adapter registrations ────────────────────────────────────────────
const registry = new Map([
  ['bigquery', bigqueryAdapter],
  ['mysql',    mysqlAdapter],
  ['postgres', postgresAdapter],
]);

/**
 * Retrieves the adapter for the given SQL dialect.
 *
 * @param {string} dialect - e.g. 'bigquery', 'mysql', 'postgres'
 * @returns {{ execute: Function }} The adapter module.
 * @throws {ExecutionError} If no adapter is registered for the dialect.
 */
export const getAdapter = (dialect) => {
  const adapter = registry.get(dialect?.toLowerCase());
  if (!adapter) {
    throw new ExecutionError(
      ERROR_TYPES.CONFIG,
      `No execution adapter registered for dialect: "${dialect}". ` +
      `Supported dialects: ${[...registry.keys()].join(', ')}.`
    );
  }
  return adapter;
};

/**
 * Registers a new adapter for a dialect.
 * Can override built-in adapters (e.g. for testing with mocks).
 *
 * @param {string}   dialect - Lowercase dialect identifier.
 * @param {{ execute: Function }} adapter - Adapter module implementing execute().
 */
export const registerAdapter = (dialect, adapter) => {
  if (typeof adapter?.execute !== 'function') {
    throw new Error(`Adapter for "${dialect}" must export an execute() function.`);
  }
  registry.set(dialect.toLowerCase(), adapter);
};

/**
 * Returns the list of all registered dialect names.
 * @returns {string[]}
 */
export const getSupportedDialects = () => [...registry.keys()];