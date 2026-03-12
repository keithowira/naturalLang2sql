// Converts a structured schema object into the text format the LLM prompt expects.
// Keeping this as its own module means future phases can swap in DDL-format,
// JSON Schema format, or RAG-retrieved chunks without touching prompt logic.

/**
 * Formats a schema context object into a human-readable string for LLM injection.
 *
 * @param {Object} schemaContext - The schema definition object.
 * @param {Array<{
 *   tableName: string,
 *   columns: Array<{ name: string, type: string, description?: string }>
 * }>} schemaContext.tables - Array of table definitions.
 *
 * @returns {string} Formatted schema string ready for prompt injection.
 *
 * @example
 * formatSchema({
 *   tables: [{
 *     tableName: 'sector_downtime',
 *     columns: [
 *       { name: 'sector_name', type: 'STRING' },
 *       { name: 'downtime_minutes', type: 'INTEGER' },
 *       { name: 'recorded_at', type: 'TIMESTAMP' },
 *     ]
 *   }]
 * })
 * // Returns:
 * // "Table: sector_downtime\nColumns:\n- sector_name (STRING)\n- downtime_minutes (INTEGER)\n..."
 */
export const formatSchema = (schemaContext) => {
  if (!schemaContext?.tables || !Array.isArray(schemaContext.tables)) {
    throw new SchemaFormattingError(
      'schemaContext must have a "tables" array. ' +
      'Expected: { tables: [{ tableName, columns: [{ name, type }] }] }'
    );
  }

  if (schemaContext.tables.length === 0) {
    throw new SchemaFormattingError('schemaContext.tables is empty — cannot generate SQL without schema.');
  }

  return schemaContext.tables
    .map((table) => {
      validateTableDefinition(table);

      const columnLines = table.columns
        .map((col) => {
          const description = col.description ? ` -- ${col.description}` : '';
          return `- ${col.name} (${col.type.toUpperCase()})${description}`;
        })
        .join('\n');

      return `Table: ${table.tableName}\nColumns:\n${columnLines}`;
    })
    .join('\n\n');
};

/**
 * Validates a single table definition object.
 * Throws SchemaFormattingError with a clear message if invalid.
 */
const validateTableDefinition = (table) => {
  if (!table.tableName || typeof table.tableName !== 'string') {
    throw new SchemaFormattingError(
      `Invalid table definition: missing or non-string "tableName". Got: ${JSON.stringify(table)}`
    );
  }
  if (!Array.isArray(table.columns) || table.columns.length === 0) {
    throw new SchemaFormattingError(
      `Table "${table.tableName}" has no columns defined.`
    );
  }
  table.columns.forEach((col, idx) => {
    if (!col.name || !col.type) {
      throw new SchemaFormattingError(
        `Table "${table.tableName}", column at index ${idx} is missing "name" or "type". Got: ${JSON.stringify(col)}`
      );
    }
  });
};

// ── Custom Error ─────────────────────────────────────────────────────────────
// Typed errors allow callers to distinguish schema problems from LLM problems.
export class SchemaFormattingError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SchemaFormattingError';
  }
}
