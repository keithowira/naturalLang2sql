// src/sql/generateSQL.js
// Phase 1 + Phase 2 integrated pipeline.
//
// Pipeline:
//   NL question
//     ↓ buildPrompt()       — construct system + user prompt
//     ↓ callLLM()           — send to LLM, get raw response
//     ↓ parseSQLResponse()  — extract SQL string, first-pass blocklist check
//     ↓ prepareSQL()        — AST parse → validate → rewrite (Phase 2)
//     ↓ GenerateResult      — structured JSON response

import 'dotenv/config';
import { buildPrompt } from './promptBuilder.js';
import { callLLM } from '../llm/llmClient.js';
import { parseSQLResponse } from './sqlParser.js';
import { prepareSQL } from '../validation/prepareSQL.js';

/**
 * Generates a validated, execution-ready SQL query from a natural language question.
 *
 * On success returns a result with valid:true and the final SQL.
 * On validation failure returns valid:false with a descriptive error — never throws
 * for business-logic failures, only for infrastructure failures (LLM API down, etc.).
 *
 * @param {Object} params
 * @param {string} params.question      - Natural language analytics question.
 * @param {Object} params.schemaContext - Schema definition for the target database.
 * @param {'bigquery'|'mysql'|'postgres'} params.dialect - Target SQL dialect.
 * @param {Object} [params.policy]      - Optional validation policy overrides.
 *
 * @returns {Promise<GenerateResult>}
 *
 * @throws {PromptBuildError}   If question, schema, or dialect inputs are invalid.
 * @throws {LLMClientError}     If the LLM API call fails after retries.
 *
 * @example
 * const result = await generateSQL({
 *   question: "Show the top 5 sectors with highest downtime this week",
 *   schemaContext: {
 *     tables: [{
 *       tableName: 'sector_downtime',
 *       columns: [
 *         { name: 'sector_name',      type: 'STRING' },
 *         { name: 'downtime_minutes', type: 'INTEGER' },
 *         { name: 'recorded_at',      type: 'TIMESTAMP' },
 *       ]
 *     }]
 *   },
 *   dialect: 'bigquery'
 * });
 *
 * // Success:
 * // {
 * //   valid: true,
 * //   sql: "SELECT sector_name, SUM(downtime_minutes) AS total_downtime ...",
 * //   warnings: [],
 * //   metadata: {
 * //     dialect: 'bigquery',
 * //     generatedAt: '2025-01-01T00:00:00.000Z',
 * //     durationMs: 1240,
 * //     llm: { durationMs: 980 },
 * //     validation: { wasRewritten: false, tablesReferenced: ['SECTOR_DOWNTIME'], ... },
 * //     question: { length: 52, tablesInSchema: ['sector_downtime'] }
 * //   }
 * // }
 *
 * // Validation failure (LLM generated unsafe SQL):
 * // {
 * //   valid: false,
 * //   sql: '',
 * //   warnings: [],
 * //   error: 'Forbidden SQL keyword detected: DROP ...',
 * //   metadata: { ... generatedAt, durationMs, question }
 * // }
 */
export const generateSQL = async ({ question, schemaContext, dialect, policy = {} }) => {
  const startTime = Date.now();

  // [FUTURE PHASE 5] — Load tenant-specific policy overrides and merge here.
  // [FUTURE PHASE 5] — Enforce per-tenant schema whitelist before prompt build.
  // [FUTURE PHASE 6] — Emit request_start event to observability module.

  // ── Step 1: Build prompt ───────────────────────────────────────────────────
  // Throws PromptBuildError on invalid inputs — let it propagate; caller handles.
  const { systemPrompt, userPrompt } = buildPrompt({ question, schemaContext, dialect });

  // ── Step 2: Call LLM ───────────────────────────────────────────────────────
  // Throws LLMClientError on API failure after retries — let it propagate.
  const llmStart = Date.now();
  const rawResponse = await callLLM({ systemPrompt, userPrompt });
  const llmDurationMs = Date.now() - llmStart;

  // [FUTURE PHASE 6] — Capture token usage from rawResponse here for billing ledger.

  // ── Step 3: Extract SQL string from LLM response ───────────────────────────
  // First-pass safety check: blocklist + SELECT assertion + JSON parse.
  // Returns { sql: "" } for unanswerable questions — prepareSQL handles that case.
  // Returns { sql: "..." } for normal output.
  // Throws SQLParseError if response is structurally malformed — let it propagate.
  const { sql: rawSql } = parseSQLResponse(rawResponse);

  // ── Step 4: Validate and rewrite (Phase 2 guardrail layer) ────────────────
  // prepareSQL never throws — all outcomes (including empty SQL) come back as
  // a structured { valid, sql, warnings, error?, metadata? } object.
  // This is intentional: validation failures are business-logic events, not
  // exceptions. The caller decides how to surface them.
  const prepared = prepareSQL({ sql: rawSql, schemaContext, dialect, policy });

  // [FUTURE PHASE 4] — If prepared.valid, pass prepared.metadata to cost estimator.
  // [FUTURE PHASE 6] — Emit validation result event to audit logger regardless of valid.

  const totalDurationMs = Date.now() - startTime;

  // ── Step 5: Assemble unified result ───────────────────────────────────────
  return buildResult({
    prepared,
    question,
    schemaContext,
    dialect,
    llmDurationMs,
    totalDurationMs,
  });
};

// ── Result builder ─────────────────────────────────────────────────────────────
// Merges the Phase 1 generation metadata with the Phase 2 validation metadata
// into a single, stable output contract.
//
// Keeping this as a separate function makes the shape easy to change in one place
// and easy to unit-test independently of the full async pipeline.
const buildResult = ({ prepared, question, schemaContext, dialect, llmDurationMs, totalDurationMs }) => {
  // Metadata that is always present regardless of valid/invalid outcome
  const baseMeta = {
    generatedAt:  new Date().toISOString(),
    durationMs:   totalDurationMs,
    llm:          { durationMs: llmDurationMs },
    question:     {
      length:         question.length,
      tablesInSchema: schemaContext.tables?.map((t) => t.tableName) ?? [],
    },
    // [FUTURE PHASE 6] — Add requestId, tenantId, userId here.
    // [FUTURE PHASE 6] — Add llm.tokenUsage: { input, output } here.
  };

  if (!prepared.valid) {
    return {
      valid:    false,
      sql:      '',
      warnings: [],
      error:    prepared.error,
      metadata: {
        ...baseMeta,
        dialect,
        // [FUTURE PHASE 4] — Cost estimator skipped; log the skip reason.
      },
    };
  }

  return {
    valid:    true,
    sql:      prepared.sql,
    warnings: prepared.warnings,
    metadata: {
      ...baseMeta,
      dialect,
      // Validation + rewrite details from Phase 2
      validation: {
        wasRewritten:      prepared.metadata.wasRewritten,
        tablesReferenced:  prepared.metadata.tablesReferenced,
        columnsReferenced: prepared.metadata.columnsReferenced,
        limitApplied:      prepared.metadata.limitApplied,
        originalSql:       prepared.metadata.originalSql,
      },
      // [FUTURE PHASE 4] — Add costEstimate: { bytesProcessed, estimatedUsd } here.
    },
  };
};

/**
 * @typedef {Object} GenerateResult
 * @property {boolean}          valid      - True if SQL passed generation + validation.
 * @property {string}           sql        - Final execution-ready SQL (empty on failure).
 * @property {string[]}         warnings   - Non-fatal warnings (LIMIT added, clamped, etc.).
 * @property {string}           [error]    - Failure reason in plain English (only on failure).
 * @property {GenerateMetadata} metadata   - Always present.
 *
 * @typedef {Object} GenerateMetadata
 * @property {string}  generatedAt   - ISO timestamp.
 * @property {number}  durationMs    - Total pipeline duration.
 * @property {string}  dialect       - SQL dialect used.
 * @property {{ durationMs: number }} llm - LLM call timing.
 * @property {{ length: number, tablesInSchema: string[] }} question - Input context.
 * @property {ValidationMeta} [validation] - Phase 2 details (only on valid:true).
 *
 * @typedef {Object} ValidationMeta
 * @property {boolean}      wasRewritten      - SQL was modified by the rewriter.
 * @property {string[]}     tablesReferenced  - Tables found in the generated SQL.
 * @property {string[]|null} columnsReferenced - Columns in the SELECT clause.
 * @property {number|null}  limitApplied      - Final LIMIT value.
 * @property {string}       originalSql       - SQL before rewriting (for audit).
 */