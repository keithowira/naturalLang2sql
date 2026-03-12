// src/validation/queryRewriter.js
// SQL rewrite layer — applies deterministic post-validation transformations.
//
// The rewriter runs AFTER validation on SQL that has already passed all checks.
// It uses node-sql-parser to manipulate the AST directly where possible,
// falling back to targeted regex only for simple string operations (LIMIT, semicolons).
//
// Transformations (in order):
//   1. Normalize whitespace
//   2. Strip trailing semicolons
//   3. Strip comments
//   4. Enforce LIMIT — add defaultLimit if absent, clamp if over maxLimit
//
// [FUTURE PHASE 7] — Inject tenant-level row-security WHERE clauses via AST here.
import pkg from 'node-sql-parser';

import { DEFAULT_POLICY } from '../config/validationPolicy.js';

const { Parser } = pkg;
const parser = new Parser();

const DIALECT_MAP = {
  bigquery: 'BigQuery',
  mysql:    'MySQL',
  postgres: 'PostgresQL',
};

export const rewriteSQL = ({ sql, dialect, policy = {} }) => {
  const activePolicy = { ...DEFAULT_POLICY, ...policy };
  const rewrites     = [];

  let rewritten = sql;

  // ── 1. Normalize whitespace ────────────────────────────────────────────────
  rewritten = rewritten.replace(/\r\n/g, '\n').replace(/\t/g, ' ').replace(/ {2,}/g, ' ').trim();

  // ── 2. Strip trailing semicolons ──────────────────────────────────────────
  if (/;\s*$/.test(rewritten)) {
    rewritten = rewritten.replace(/;\s*$/, '').trimEnd();
    rewrites.push('Removed trailing semicolon.');
  }

  // ── 3. Strip comments ─────────────────────────────────────────────────────
  if (/--/.test(rewritten) || /\/\*/.test(rewritten)) {
    rewritten = rewritten
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/--[^\n]*/g, ' ')
      .replace(/ {2,}/g, ' ')
      .trim();
    rewrites.push('Stripped SQL comments.');
  }

  // ── 4. Enforce LIMIT via AST manipulation ─────────────────────────────────
  // Prefer AST-based rewrite so LIMIT is inserted structurally, not via string splice.
  const { rewritten: limitRewritten, rewrites: limitRewrites } = enforceLimitViaAST(
    rewritten, dialect, activePolicy
  );
  rewritten = limitRewritten;
  rewrites.push(...limitRewrites);

  return {
    sql:         rewritten,
    rewrites,
    wasModified: rewrites.length > 0,
  };
};

// ── LIMIT via AST ──────────────────────────────────────────────────────────────
// Parses the SQL into an AST, modifies the limit node, then re-serialises.
// Falls back to regex if the AST round-trip fails for any reason.
const enforceLimitViaAST = (sql, dialect, policy) => {
  const rewrites = [];
  const database = DIALECT_MAP[dialect] ?? 'MySQL';
  const opt      = { database };

  try {
    const ast          = parser.astify(sql, opt);
    const primaryAst   = Array.isArray(ast) ? ast[0] : ast;
    const currentLimit = readLimitFromAst(primaryAst);

    if (currentLimit === null) {
      // Add LIMIT node
      primaryAst.limit = buildLimitNode(policy.defaultLimit);
      rewrites.push(`Added missing LIMIT ${policy.defaultLimit}.`);
    } else if (currentLimit > policy.maxLimit) {
      // Clamp existing LIMIT node
      setLimitOnAst(primaryAst, policy.maxLimit);
      rewrites.push(`Clamped LIMIT from ${currentLimit} to ${policy.maxLimit}.`);
    }

    // Re-serialise to SQL string
    const serialised = parser.sqlify(Array.isArray(ast) ? ast[0] : ast, opt);
    return { rewritten: serialised, rewrites };

  } catch {
    // AST round-trip failed (can happen with complex dialect-specific syntax).
    // Fall back to regex — still correct, just not AST-precise.
    return enforceLimitViaRegex(sql, policy, rewrites);
  }
};

const readLimitFromAst = (ast) => {
  const lim = ast?.limit;
  if (!lim) return null;
  if (Array.isArray(lim.value)) {
    const num = lim.value.find((v) => typeof v?.value === 'number');
    return num?.value ?? null;
  }
  if (typeof lim.value === 'number') return lim.value;
  return null;
};

const buildLimitNode = (value) => ({
  seperator: '',
  value: [{ type: 'number', value }],
});

const setLimitOnAst = (ast, value) => {
  if (Array.isArray(ast.limit?.value)) {
    const num = ast.limit.value.find((v) => typeof v?.value === 'number');
    if (num) num.value = value;
  }
};

// ── Regex fallback for LIMIT ───────────────────────────────────────────────────
const enforceLimitViaRegex = (sql, policy, rewrites) => {
  const match = sql.match(/\bLIMIT\s+(\d+)/i);
  const current = match ? parseInt(match[1], 10) : null;

  if (current === null) {
    const rewritten = sql.replace(/;\s*$/, '').trimEnd() + ` LIMIT ${policy.defaultLimit}`;
    rewrites.push(`Added missing LIMIT ${policy.defaultLimit} (regex fallback).`);
    return { rewritten, rewrites };
  }

  if (current > policy.maxLimit) {
    const rewritten = sql.replace(/\bLIMIT\s+\d+/i, `LIMIT ${policy.maxLimit}`);
    rewrites.push(`Clamped LIMIT from ${current} to ${policy.maxLimit} (regex fallback).`);
    return { rewritten, rewrites };
  }

  return { rewritten: sql, rewrites };
};