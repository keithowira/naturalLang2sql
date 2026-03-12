// src/execution/resultNormalizer.js
// Converts raw database results (which differ significantly per driver) into
// a single, stable output format consumed by the rest of the pipeline.
//
// Every adapter calls one of these normalizers before returning.
// Nothing outside this module should touch raw driver row formats.
//
// Unified output format:
// {
//   columns: string[],          — column names in SELECT order
//   rows:    (string|number|boolean|null)[][],  — values as parallel arrays
//   rowCount: number,
//   executionTimeMs: number
// }
//
// Design note: rows-as-arrays (not objects) is intentional.
// It's more compact for serialization, predictable for frontend rendering,
// and avoids key collisions when column aliases duplicate names.
//
// [FUTURE PHASE 7] — Add a toObjects() helper here for cache serialization if needed.

/**
 * Normalizes BigQuery query results.
 * BQ rows are plain objects; schema comes from job metadata fields.
 *
 * @param {Object[]} rows      - Array of row objects from BQ job.
 * @param {Object[]} schema    - BQ job schema fields: [{ name, type }]
 * @param {number}   execMs    - Wall-clock execution time in ms.
 * @param {number}   maxRows   - Hard cap; truncates silently if exceeded.
 * @returns {NormalizedResult}
 */
export const normalizeBigQueryResult = (rows, schema, execMs, maxRows) => {
  const columns = schema?.map((f) => f.name) ?? (rows[0] ? Object.keys(rows[0]) : []);
  const cappedRows = rows.slice(0, maxRows);

  return {
    columns,
    rows: cappedRows.map((row) => columns.map((col) => serializeValue(row[col]))),
    rowCount: cappedRows.length,
    executionTimeMs: execMs,
    ...(rows.length > maxRows ? { truncated: true, totalRows: rows.length } : {}),
  };
};

/**
 * Normalizes PostgreSQL query results.
 * pg driver returns result.fields (column metadata) and result.rows (objects).
 *
 * @param {Object[]} fields   - pg result.fields: [{ name }]
 * @param {Object[]} rows     - pg result.rows: array of row objects
 * @param {number}   execMs
 * @param {number}   maxRows
 * @returns {NormalizedResult}
 */
export const normalizePostgresResult = (fields, rows, execMs, maxRows) => {
  const columns = fields.map((f) => f.name);
  const cappedRows = rows.slice(0, maxRows);

  return {
    columns,
    rows: cappedRows.map((row) => columns.map((col) => serializeValue(row[col]))),
    rowCount: cappedRows.length,
    executionTimeMs: execMs,
    ...(rows.length > maxRows ? { truncated: true, totalRows: rows.length } : {}),
  };
};

/**
 * Normalizes MySQL2 query results.
 * mysql2 returns [rows (objects), fields (FieldPacket[])].
 *
 * @param {Object[]} fields   - mysql2 FieldPacket array: [{ name }]
 * @param {Object[]} rows     - Array of row objects
 * @param {number}   execMs
 * @param {number}   maxRows
 * @returns {NormalizedResult}
 */
export const normalizeMysqlResult = (fields, rows, execMs, maxRows) => {
  const columns = fields.map((f) => f.name);
  const cappedRows = rows.slice(0, maxRows);

  return {
    columns,
    rows: cappedRows.map((row) => columns.map((col) => serializeValue(row[col]))),
    rowCount: cappedRows.length,
    executionTimeMs: execMs,
    ...(rows.length > maxRows ? { truncated: true, totalRows: rows.length } : {}),
  };
};

// ── Value serializer ──────────────────────────────────────────────────────────
// Converts DB-native types to JSON-safe primitives.
// Each DB driver has quirks (BQ BigInt, pg Date objects, mysql2 Buffer) —
// this function handles them all in one place.
const serializeValue = (value) => {
  if (value === null || value === undefined) return null;

  // BigQuery returns BigInt for INTEGER columns in some SDK versions
  if (typeof value === 'bigint') return Number(value);

  // Date objects → ISO string (consistent across timezones)
  if (value instanceof Date) return value.toISOString();

  // Buffer (e.g. mysql2 BLOB) → base64 string
  if (Buffer.isBuffer(value)) return value.toString('base64');

  // Plain primitive: string, number, boolean — pass through
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }

  // Nested objects (e.g. BQ STRUCT, ARRAY) → JSON string
  // Frontend can parse if needed; we don't try to flatten nested structures.
  return JSON.stringify(value);
};

/**
 * @typedef {Object} NormalizedResult
 * @property {string[]}                              columns        - Column names.
 * @property {(string|number|boolean|null)[][]}      rows           - Row values as arrays.
 * @property {number}                                rowCount       - Rows returned.
 * @property {number}                                executionTimeMs - Execution wall time.
 * @property {boolean}                               [truncated]    - True if maxRows was hit.
 * @property {number}                                [totalRows]    - Original count if truncated.
 */