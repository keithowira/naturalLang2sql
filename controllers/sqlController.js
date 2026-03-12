// src/controllers/sqlController.js
// Phase 6 controller — full pipeline: generate → validate → cost → execute.
//
// Phase 6 change vs Phase 5:
//   execute: true is now a first-class, fully integrated path.
//   connectionConfig is normalised before reaching executeQuery().
//   Cost rejection blocks execution (query not run if cost.approved is false).
//
// [FUTURE PHASE 7] — Replace schemaContext from payload with schema registry lookup.
// [FUTURE PHASE 9] — Extract tenantId from JWT; load per-tenant policy + cost limits.
// [FUTURE PHASE 10] — Check query result cache before executeQuery(); write after.

import { generateSQL }       from '../sql/sqlGenerator.js';
import { estimateQueryCost } from '../cost/estimateQueryCost.js';
import { executeQuery }      from '../execution/executionEngine.js';

export const generateSQLHandler = async (req, res, next) => {
  const { label, params } = req.body;
  const {
    question,
    schemaContext,
    dialect,
    policy            = {},
    execute: shouldExecute = false,
    connectionConfig,
  } = params;

  // ── Phase 1 + 2: Generate and validate SQL ─────────────────────────────────
  let generated;
  try {
    generated = await generateSQL({ question, schemaContext, dialect, policy });
  } catch (err) {
    return next(err);
  }

  if (!generated.valid) {
    return res.status(422).json({
      success: false,
      error:   'SQL validation failed',
      details: generated.error,
      warnings: generated.warnings ?? [],
    });
  }

  if (!generated.sql) {
    return res.status(422).json({
      success: false,
      error:   'Question not answerable from the provided schema',
    });
  }

  // ── Phase 4: Cost estimation ───────────────────────────────────────────────
  const cost = estimateQueryCost({ sql: generated.sql, dialect });

  // ── Cost gate: block execution if cost is rejected ─────────────────────────
  // We still return the SQL so the caller can inspect it, just not the results.
  if (shouldExecute && !cost.approved) {
    return res.status(402).json({
      success: false,
      error:   'Query rejected: estimated cost exceeds the allowed limit',
      details: cost.reason,
      generatedSQL:  generated.sql,
      costEstimation: buildCostBlock(cost),
    });
  }

  // ── Phase 3: Execution (opt-in) ────────────────────────────────────────────
  let execution = null;
  if (shouldExecute) {
    // Normalise connectionConfig — payload uses "dbschema" for BQ dataset
    const normalisedConfig = normaliseConnectionConfig(connectionConfig, dialect);
    execution = await executeQuery({ sql: generated.sql, dialect, connectionConfig: normalisedConfig });
  }

  res.json(buildResponse({ label, question, dialect, generated, cost, execution }));
};

// ── Response builder (exported for unit tests) ────────────────────────────────
export const buildResponse = ({ label, question, dialect, generated, cost, execution }) => {
  const vm = generated.metadata?.validation ?? {};

  const response = {
    success: true,
    ...(label && { label }),
    question,
    dialect,
    generatedSQL: vm.originalSql ?? generated.sql,
    validatedSQL: generated.sql,
    warnings:     generated.warnings ?? [],
    validation: {
      wasRewritten:      vm.wasRewritten      ?? false,
      tablesReferenced:  vm.tablesReferenced  ?? [],
      columnsReferenced: vm.columnsReferenced ?? [],
      limitApplied:      vm.limitApplied      ?? null,
    },
    costEstimation: buildCostBlock(cost),
    metadata: {
      generatedAt:    new Date().toISOString(),
      durationMs:     generated.metadata?.durationMs      ?? null,
      llmDurationMs:  generated.metadata?.llm?.durationMs ?? null,
    },
  };

  if (execution) {
    response.queryResult = execution.success
      ? {
          success:         true,
          columns:         execution.data.columns,
          rows:            execution.data.rows,
          rowCount:        execution.data.rowCount,
          executionTimeMs: execution.data.executionTimeMs,
          ...(execution.data.truncated ? { truncated: true, totalRows: execution.data.totalRows } : {}),
        }
      : {
          success:   false,
          error:     execution.error,
          details:   execution.details,
          retryable: execution.retryable,
        };
  }

  return response;
};

// ── Helpers ────────────────────────────────────────────────────────────────────
const buildCostBlock = (cost) => ({
  approved:         cost.approved,
  estimatedCostUsd: cost.estimatedCostUsd,
  riskLevel:        cost.riskLevel,
  ...(cost.reason                ? { reason:               cost.reason }               : {}),
  ...(cost.estimatedBytesScanned ? { estimatedBytesScanned: cost.estimatedBytesScanned } : {}),
});

// Normalises the payload's connectionConfig for the execution engine.
// Handles the "dbschema" alias used in Phase 6 Postman payloads (→ "dataset" for BQ).
// [FUTURE PHASE 9] — Merge tenant-level credential overrides from Vault here.
const normaliseConnectionConfig = (cfg, dialect) => {
  if (dialect === 'bigquery' && cfg.dbschema && !cfg.dataset) {
    const { dbschema, ...rest } = cfg;
    return { ...rest, dataset: dbschema };
  }
  return cfg;
};