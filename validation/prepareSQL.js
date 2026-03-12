// src/validation/prepareSQL.js
// Phase 2 public API — orchestrates validate → rewrite.
//
// Pipeline:
//   sql (from generateSQL)
//     ↓ parseSQLAst(sql, dialect)  — node-sql-parser AST
//     ↓ validateSQL                — all safety and policy checks
//     ↓ rewriteSQL                 — LIMIT enforcement, comment stripping
//     ↓ PrepareResult              — structured output for Phase 3+

import { validateSQL } from './sqlValidator.js';
import { rewriteSQL }  from './queryRewriter.js';
import { buildPolicy } from '../config/validationPolicy.js';

export const prepareSQL = ({ sql, schemaContext, dialect, policy = {} }) => {
  const activePolicy = buildPolicy(policy);

  if (!sql?.trim()) {
    return {
      valid:    false,
      sql:      '',
      warnings: [],
      error:    'SQL is empty. The question may not be answerable from the provided schema.',
    };
  }

  const validation = validateSQL({ sql, schemaContext, dialect, policy: activePolicy });

  if (!validation.valid) {
    return { valid: false, sql: '', warnings: [], error: validation.error };
  }

  const rewrite = rewriteSQL({ sql, dialect, policy: activePolicy });

  return {
    valid:    true,
    sql:      rewrite.sql,
    warnings: [...(validation.warnings ?? []), ...(rewrite.rewrites ?? [])],
    metadata: {
      dialect,
      wasRewritten:      rewrite.wasModified,
      tablesReferenced:  validation.ast?.tables  ?? [],
      columnsReferenced: validation.ast?.columns ?? [],
      limitApplied:      extractLimit(rewrite.sql),
      originalSql:       sql,
    },
  };
};

const extractLimit = (sql) => {
  const m = sql.match(/\bLIMIT\s+(\d+)/i);
  return m ? parseInt(m[1], 10) : null;
};