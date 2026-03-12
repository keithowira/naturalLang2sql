// src/middleware/validate.js
// Request validation for POST /api/generate-sql.
// Phase 6 extends Phase 5 validation with connectionConfig checks.

const SUPPORTED_DIALECTS      = ['bigquery', 'mysql', 'postgres'];
const REQUIRED_BQ_FIELDS      = ['projectId'];
const REQUIRED_MYSQL_FIELDS   = ['host', 'database', 'user', 'password'];
const REQUIRED_PG_FIELDS      = ['host', 'database', 'user', 'password'];

export const validate = (req, res, next) => {
  const errors = validatePayload(req.body);
  if (errors.length > 0) {
    return res.status(400).json({ success: false, error: 'Validation failed', errors });
  }
  next();
};

export const validatePayload = (body) => {
  if (!body?.params) return ['params is required'];

  const { question, schemaContext, dialect, execute: shouldExecute, connectionConfig } = body.params;
  const errors = [];

  // ── question ───────────────────────────────────────────────────────────────
  if (!question?.trim()) {
    errors.push('params.question is required');
  } else if (question.length > 2000) {
    errors.push('params.question must not exceed 2000 characters');
  }

  // ── schemaContext ──────────────────────────────────────────────────────────
  if (!schemaContext || !Array.isArray(schemaContext.tables)) {
    errors.push('params.schemaContext.tables must be an array');
  } else if (schemaContext.tables.length === 0) {
    errors.push('params.schemaContext.tables must contain at least one table');
  } else {
    schemaContext.tables.forEach((table, i) => {
      if (!table.tableName) {
        errors.push(`params.schemaContext.tables[${i}].tableName is required`);
      }
      if (!Array.isArray(table.columns) || table.columns.length === 0) {
        errors.push(`params.schemaContext.tables[${i}].columns must be a non-empty array`);
      } else {
        table.columns.forEach((col, ci) => {
          if (!col.name || !col.type) {
            errors.push(`params.schemaContext.tables[${i}].columns[${ci}] requires name and type`);
          }
        });
      }
    });
  }

  // ── dialect ────────────────────────────────────────────────────────────────
  if (!dialect) {
    errors.push('params.dialect is required');
  } else if (!SUPPORTED_DIALECTS.includes(dialect)) {
    errors.push(`params.dialect must be one of: ${SUPPORTED_DIALECTS.join(', ')}`);
  }

  // ── connectionConfig (required only when execute: true) ───────────────────
  if (shouldExecute) {
    if (!connectionConfig || typeof connectionConfig !== 'object') {
      errors.push('params.connectionConfig is required when params.execute is true');
    } else {
      errors.push(...validateConnectionConfig(connectionConfig, dialect));
    }
  }

  return errors;
};

// ── connectionConfig field validation ─────────────────────────────────────────
const validateConnectionConfig = (cfg, dialect) => {
  const errors = [];

  const required = dialect === 'bigquery'  ? REQUIRED_BQ_FIELDS
                 : dialect === 'mysql'     ? REQUIRED_MYSQL_FIELDS
                 : dialect === 'postgres'  ? REQUIRED_PG_FIELDS
                 : [];

  for (const field of required) {
    if (!cfg[field]) {
      errors.push(`params.connectionConfig.${field} is required for dialect "${dialect}"`);
    }
  }

  // BigQuery: dataset lives at connectionConfig.dbschema (payload convention) or .dataset
  if (dialect === 'bigquery' && !cfg.dataset && !cfg.dbschema) {
    errors.push('params.connectionConfig.dataset (or dbschema) is required for BigQuery');
  }

  return errors;
};