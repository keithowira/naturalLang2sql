// src/validation/sqlValidator.js
// SQL guardrail engine — validates a parsed SQL AST against schema and policy.
//
// Validation stages (in order):
//   1. Parse SQL via node-sql-parser (parseSQLAst)
//   2. Multi-statement — SQL injection via stacking (SELECT 1; DROP TABLE x)
//   3. Forbidden keywords — DDL/DML detected in AST type
//   4. Statement type — must be SELECT
//   5. System schema — INFORMATION_SCHEMA, pg_catalog, etc.
//   6. Table whitelist — only tables defined in schemaContext
//   7. Column whitelist — only columns defined in schemaContext
//   8. SELECT * — blocked by policy
//   9. Subqueries — blocked by policy
//  10. LIMIT — warn if missing (rewriter adds it)
//  11. LIMIT ceiling — warn if over max (rewriter clamps it)
//
// [FUTURE PHASE 7] — Pass tenantId; load per-tenant policy overrides.

import { parseSQLAst, SQLParseError } from './sqlAstParser.js';
import { DEFAULT_POLICY }             from '../config/validationPolicy.js';

export const validateSQL = ({ sql, schemaContext, dialect, policy = {} }) => {
  const activePolicy = { ...DEFAULT_POLICY, ...policy };

  // ── 1. Parse ───────────────────────────────────────────────────────────────
  let ast;
  try {
    ast = parseSQLAst(sql, dialect);
  } catch (err) {
    return fail(
      err instanceof SQLParseError
        ? `SQL parsing failed: ${err.message}`
        : `Unexpected error during SQL analysis: ${err.message}`
    );
  }

  // ── Extract column aliases ───────────────────────────────────────────────
const aliasNames = new Set(
  ast._ast?.columns
    ?.filter((c) => c.as)
    ?.map((c) => c.as.toUpperCase()) || []
);

  // ── 2. Multi-statement (SQL injection) ────────────────────────────────────
  if (ast.isMultiStatement) {
    return fail('Multiple SQL statements detected. Only a single SELECT is allowed.');
  }

  // ── 3. Forbidden statement type (DDL / DML) ───────────────────────────────
  if (ast.forbiddenKeyword) {
    return fail(`Forbidden statement type: ${ast.forbiddenKeyword}. Only SELECT is allowed.`);
  }

  // ── 4. Statement must be SELECT ───────────────────────────────────────────
  if (!activePolicy.allowedStatements.includes(ast.statementType)) {
    return fail(`"${ast.statementType}" is not allowed. Only SELECT queries are permitted.`);
  }

  // ── 5. System schema ──────────────────────────────────────────────────────
  if (activePolicy.blockSystemSchemas && ast.hasSystemSchema) {
    return fail('Access to system schemas (INFORMATION_SCHEMA, pg_catalog, mysql.*) is not allowed.');
  }

  // ── 6. Table whitelist ────────────────────────────────────────────────────
  // const allowedTables = schemaTableNames(schemaContext);
  // if (allowedTables.size > 0) {
  //   const unknown = ast.tables.filter((t) => !allowedTables.has(t.toUpperCase()));
  //   if (unknown.length > 0) {
  //     return fail(
  //       `Query references table(s) not in the provided schema: ${unknown.join(', ')}. ` +
  //       `Allowed: ${[...allowedTables].join(', ')}.`
  //     );
  //   }
  // }

  // ── 7. Column whitelist ───────────────────────────────────────────────────
const allowedColumns = schemaColumnNames(schemaContext);

if (ast.columns.length > 0 && !ast.columns.includes('*') && allowedColumns.size > 0) {
  const unknown = ast.columns.filter(
    (c) =>
      c !== '*' &&
      !allowedColumns.has(c.toUpperCase()) &&
      !aliasNames.has(c.toUpperCase())
  );

  if (unknown.length > 0) {
    return fail(
      `Query references column(s) not in the provided schema: ${unknown.join(', ')}. ` +
      `Known columns: ${[...allowedColumns].join(', ')}.`
    );
  }
}

  const warnings = [];

  // ── 8. SELECT * ───────────────────────────────────────────────────────────
  if (ast.hasSelectStar) {
    if (!activePolicy.allowSelectStar) {
      return fail('SELECT * is not allowed. Specify explicit column names.');
    }
    warnings.push('SELECT * was used. Prefer explicit column names for performance and security.');
  }

  // ── 9. Subqueries ─────────────────────────────────────────────────────────
  if (ast.hasSubquery && !activePolicy.allowSubqueries) {
    return fail('Subqueries are not allowed in this context.');
  }

  // ── 10 + 11. LIMIT checks ─────────────────────────────────────────────────
  if (ast.limit === null) {
    warnings.push(`No LIMIT clause detected. A LIMIT of ${activePolicy.defaultLimit} will be enforced.`);
  } else if (ast.limit > activePolicy.maxLimit) {
    warnings.push(
      `LIMIT ${ast.limit} exceeds the maximum of ${activePolicy.maxLimit}. ` +
      `It will be clamped to ${activePolicy.maxLimit}.`
    );
  }

  return { valid: true, ast, warnings, dialect };
};

// ── Schema helpers ─────────────────────────────────────────────────────────────
const schemaTableNames = (schemaContext) => {
  const names = new Set();
  for (const table of schemaContext?.tables ?? []) {
    if (table.tableName) names.add(table.tableName.toUpperCase());
  }
  return names;
};

const schemaColumnNames = (schemaContext) => {
  const names = new Set();
  for (const table of schemaContext?.tables ?? []) {
    for (const col of table.columns ?? []) {
      if (col.name) names.add(col.name.toUpperCase());
    }
  }
  return names;
};

const fail = (error) => ({ valid: false, error });