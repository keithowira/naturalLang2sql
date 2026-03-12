// src/validation/sqlAstParser.js
// SQL analysis layer — powered by node-sql-parser.
//
// Replaces the hand-rolled tokenizer with a proper AST parser that handles
// complex JOINs, subqueries, aliased columns, CTEs, and multi-statement
// detection accurately.
//
// Install: npm install node-sql-parser
//
// [FUTURE PHASE 7] — Tenant dialect passed through from auth context.

import pkg from 'node-sql-parser';

const { Parser } = pkg;
const parser = new Parser();
// node-sql-parser's database option strings (note 'PostgresQL' — their spelling).
const DIALECT_MAP = {
  bigquery: 'BigQuery',
  mysql:    'MySQL',
  postgres: 'PostgresQL',
};

/**
 * Parses a SQL string into a structured analysis object.
 *
 * @param {string} sql
 * @param {string} dialect - 'bigquery' | 'mysql' | 'postgres'
 * @returns {SQLAnalysis}
 * @throws {SQLParseError}
 */
export const parseSQLAst = (sql, dialect = 'mysql') => {
  if (!sql || typeof sql !== 'string' || !sql.trim()) {
    throw new SQLParseError('SQL string is empty or not a string.');
  }

  const normalized = sql.trim();
  const database   = DIALECT_MAP[dialect] ?? 'MySQL';
  const opt        = { database };

  let ast;
  try {
    ast = parser.astify(normalized, opt);
  } catch (err) {
    throw new SQLParseError(`SQL parse error: ${err.message}`);
  }

  // node-sql-parser returns an array for multi-statement SQL.
  // const isMultiStatement = Array.isArray(ast);
  // const primaryAst       = isMultiStatement ? ast[0] : ast;

  const isMultiStatement = Array.isArray(ast) && ast.length > 1;
const primaryAst = Array.isArray(ast) ? ast[0] : ast;

  let rawTableList  = [];
  let rawColumnList = [];
  try {
    rawTableList  = parser.tableList(normalized, opt);
    rawColumnList = parser.columnList(normalized, opt);
  } catch {
    // Degrade gracefully — tableList/columnList can throw on edge cases.
  }

  return {
    statementType:    resolveStatementType(primaryAst),
    isMultiStatement,
    forbiddenKeyword: detectForbiddenKeyword(isMultiStatement ? ast : primaryAst),
    hasSelectStar:    detectSelectStar(primaryAst),
    hasSubquery:      detectSubquery(primaryAst),
    hasSystemSchema:  detectSystemSchema(rawTableList),
    tables:           extractTables(rawTableList),
    columns:          extractColumns(rawColumnList, primaryAst),
    limit:            extractLimit(primaryAst),
    raw:              normalized,
    _ast:             ast,
  };
};

// ── Statement type ─────────────────────────────────────────────────────────────
const resolveStatementType = (ast) => {
  if (!ast?.type) return 'UNKNOWN';
  return ast.type.toUpperCase();
};

// ── Forbidden keywords ─────────────────────────────────────────────────────────
// AST-based: check actual statement types, not raw text.
const FORBIDDEN_TYPES = new Set([
  'insert', 'update', 'delete', 'drop', 'alter', 'create',
  'truncate', 'grant', 'revoke', 'call', 'merge',
]);

const detectForbiddenKeyword = (astOrArray) => {
  const nodes = Array.isArray(astOrArray) ? astOrArray : [astOrArray];
  for (const node of nodes) {
    if (node?.type && FORBIDDEN_TYPES.has(node.type.toLowerCase())) {
      return node.type.toUpperCase();
    }
  }
  return null;
};

// ── SELECT * ───────────────────────────────────────────────────────────────────
// AST represents SELECT * as a column with expr.type === 'star'.
const detectSelectStar = (ast) => {
  if (!ast?.columns) return false;
  if (ast.columns === '*') return true;
  if (!Array.isArray(ast.columns)) return false;
  return ast.columns.some(
    (col) => col?.expr?.type === 'star' || col?.expr?.column === '*'
  );
};

// ── Subquery detection ─────────────────────────────────────────────────────────
const detectSubquery = (ast) => {
  if (!ast) return false;

  if (Array.isArray(ast.from)) {
    if (ast.from.some((f) => f?.expr?.type === 'select' || typeof f?.table === 'object')) {
      return true;
    }
  }

  if (containsSelectNode(ast.where)) return true;

  if (Array.isArray(ast.columns)) {
    if (ast.columns.some((c) => containsSelectNode(c?.expr))) return true;
  }

  return false;
};

const containsSelectNode = (node) => {
  if (!node || typeof node !== 'object') return false;
  if (node.type === 'select') return true;
  return Object.values(node).some((v) => v && typeof v === 'object' && containsSelectNode(v));
};

// ── System schema ──────────────────────────────────────────────────────────────
// tableList format: 'type::schema_or_null::tablename'
const SYSTEM_SCHEMAS = new Set([
  'information_schema', 'pg_catalog', 'mysql', 'sys', 'performance_schema',
]);

const detectSystemSchema = (tableList) => {
  for (const entry of tableList) {
    const [, schema = '', table = ''] = entry.split('::').map((s) => s.toLowerCase());
    if (schema && SYSTEM_SCHEMAS.has(schema)) return true;
    if (SYSTEM_SCHEMAS.has(table)) return true;
    if (table.startsWith('pg_')) return true;
    if (table === '__tables__' || table === '__tables_summary__') return true;
  }
  return false;
};

// ── Tables ─────────────────────────────────────────────────────────────────────
// tableList format: 'type::schema::tablename' — we want tablename, uppercased.
const extractTables = (tableList) => {
  const seen = new Set();
  for (const entry of tableList) {
    const parts = entry.split('::');
    const name  = parts[2] ?? '';
    if (name && name !== 'null') seen.add(name.toUpperCase());
  }
  return [...seen];
};

// ── Columns ────────────────────────────────────────────────────────────────────
// columnList format: 'type::table_or_null::colname'
// const extractColumns = (columnList, ast) => {
//   if (detectSelectStar(ast)) return ['*'];
//   const seen = new Set();
//   for (const entry of columnList) {
//     const parts = entry.split('::');
//     const col   = parts[2] ?? '';
//     if (col && col !== 'null' && col !== '.*') {
//       seen.add(col.toUpperCase());
//     }
//   }
//   return [...seen];
// };

// const extractColumns = (columnList, ast) => {
//   if (detectSelectStar(ast)) return ['*'];

//   const seen = new Set();

//   if (!Array.isArray(ast?.columns)) return [];

//   for (const col of ast.columns) {
//     const expr = col.expr;

//     // ignore aliases
//     if (col.as) continue;

//     if (expr?.column) {
//       seen.add(expr.column.toUpperCase());
//     }

//     // handle functions like SUM(col)
//     if (expr?.args?.expr?.column) {
//       seen.add(expr.args.expr.column.toUpperCase());
//     }

//     // handle nested args arrays
//     if (Array.isArray(expr?.args)) {
//       for (const arg of expr.args) {
//         if (arg?.column) seen.add(arg.column.toUpperCase());
//       }
//     }
//   }

//   return [...seen];
// };
const extractColumns = (columnList, ast) => {
  if (detectSelectStar(ast)) return ['*'];

  const seen = new Set();

  const visit = (node) => {
    if (!node || typeof node !== 'object') return;

    // Only collect real column references
    if (node.type === 'column_ref') {
      const col = node.column;

      // ensure column is a string before using it
      if (typeof col === 'string' && col !== '*' && col !== 'null') {
        seen.add(col.toUpperCase());
      }
    }

    // recursively inspect children
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        value.forEach(visit);
      } else if (value && typeof value === 'object') {
        visit(value);
      }
    }
  };

  visit(ast);

  return [...seen];
};

// ── LIMIT ──────────────────────────────────────────────────────────────────────
// AST limit: { seperator: '', value: [{ type: 'number', value: 100 }] }
// Note: 'seperator' is node-sql-parser's own typo in their AST.
const extractLimit = (ast) => {
  const lim = ast?.limit;
  if (!lim) return null;
  if (Array.isArray(lim.value)) {
    const num = lim.value.find((v) => typeof v?.value === 'number');
    return num?.value ?? null;
  }
  if (typeof lim.value === 'number') return lim.value;
  return null;
};

export class SQLParseError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SQLParseError';
  }
}

/**
 * @typedef {Object} SQLAnalysis
 * @property {string}      statementType
 * @property {boolean}     isMultiStatement
 * @property {string|null} forbiddenKeyword
 * @property {boolean}     hasSelectStar
 * @property {boolean}     hasSubquery
 * @property {boolean}     hasSystemSchema
 * @property {string[]}    tables
 * @property {string[]}    columns
 * @property {number|null} limit
 * @property {string}      raw
 * @property {object}      _ast
 */