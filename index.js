// src/example.js
// Runnable example demonstrating Phase 1 + Phase 2 pipeline.
// Run with: node src/example.js
//
// Requires a valid .env file with ANTHROPIC_API_KEY set.

import 'dotenv/config';
import { generateSQL } from './sql/sqlGenerator.js';
import { LLMClientError } from './llm/llmClient.js';
import { PromptBuildError } from './sql/promptBuilder.js';
import { SchemaFormattingError } from './schema/schemaFormatter.js';

// ── Shared schema definitions ──────────────────────────────────────────────────

const sectorDowntimeSchema = {
  tables: [
    {
      tableName: 'sector_downtime',
      columns: [
        { name: 'sector_name',      type: 'STRING',    description: 'Name of the industry sector' },
        { name: 'downtime_minutes', type: 'INTEGER',   description: 'Total downtime in minutes' },
        { name: 'recorded_at',      type: 'TIMESTAMP', description: 'When the downtime was recorded' },
      ],
    },
  ],
};

const salesSchema = {
  tables: [
    {
      tableName: 'orders',
      columns: [
        { name: 'order_id',     type: 'INTEGER' },
        { name: 'customer_id',  type: 'INTEGER' },
        { name: 'product_name', type: 'VARCHAR' },
        { name: 'amount',       type: 'DECIMAL' },
        { name: 'created_at',   type: 'TIMESTAMP' },
        { name: 'status',       type: 'VARCHAR', description: 'pending | completed | cancelled' },
      ],
    },
    {
      tableName: 'customers',
      columns: [
        { name: 'cod',        type: 'INTEGER' },
        { name: 'name',       type: 'VARCHAR' },
        { name: 'country',    type: 'VARCHAR' },
        { name: 'created_at', type: 'TIMESTAMP' },
      ],
    },
  ],
};

const teachersLiving = {
  tables: [
    {
      tableName: 'teachers',
      columns: [
        { name: 'teacher_id',   type: 'INTEGER' },
        { name: 'phoneNumber',  type: 'INTEGER' },
        { name: 'product_name', type: 'VARCHAR' },
        { name: 'amount',       type: 'DECIMAL' },
        { name: 'created_at',   type: 'TIMESTAMP' },
        { name: 'status',       type: 'VARCHAR', description: 'pending | completed | cancelled' },
      ],
    },
    {
      tableName: 'accomodation',
      columns: [
        { name: 'accom_name', type: 'VARCHAR' },
        { name: 'cod',        type: 'INTEGER', description: 'teachers ID' },
        { name: 'country',    type: 'VARCHAR' },
        { name: 'created_at', type: 'TIMESTAMP' },
      ],
    },
  ],
};

// ── Test cases ────────────────────────────────────────────────────────────────

const testCases = [
  {
    label: 'BigQuery — Top 5 sectors by downtime this week',
    params: {
      question: 'Show the top 5 sectors with the highest downtime this week',
      schemaContext: sectorDowntimeSchema,
      dialect: 'bigquery',
    },
  },
  {
    label: 'PostgreSQL — Monthly revenue by country',
    params: {
      question: 'What is the total order revenue per country for the last 30 days?',
      schemaContext: salesSchema,
      dialect: 'postgres',
    },
  },
  {
    label: 'MySQL — Unanswerable question (column not in schema)',
    params: {
      question: 'Show the average employee salary by department',
      schemaContext: sectorDowntimeSchema,
      dialect: 'mysql',
    },
  },
  {
    label: 'MySQL — Teachers Accommodation',
    params: {
      question: 'Show me the teachers living in the country Kenya',
      schemaContext: teachersLiving,
      dialect: 'mysql',
    },
  },
];

// ── Runner ────────────────────────────────────────────────────────────────────

const run = async () => {
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('  Phase 1 + 2: SQL Generator + Validation — Example Run');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

  for (const { label, params } of testCases) {
    console.log(`▶  ${label}`);
    console.log(`   Question: "${params.question}"`);
    console.log(`   Dialect:  ${params.dialect}`);

    try {
      const result = await generateSQL(params);

      if (!result.valid) {
        // ── Phase 2 validation rejected the LLM's SQL ──────────────────────
        // This is NOT an exception — it's a structured business-logic outcome.
        // The LLM generated SQL that failed a guardrail check.
        console.log(`   ✗ Validation failed: ${result.error}`);

      } else if (result.sql === '') {
        // ── LLM determined the question is unanswerable from the schema ────
        console.log('   ⚠️  Empty SQL — question not answerable from schema');

      } else {
        // ── Success ─────────────────────────────────────────────────────────
        console.log(`   ✓ Valid SQL:`);
        console.log(indent(result.sql, 6));

        // Show any non-fatal warnings from the validation/rewrite layer
        // e.g. "Added missing LIMIT 100", "Clamped LIMIT from 9999 to 1000"
        if (result.warnings.length > 0) {
          console.log(`   ⚠️  Warnings:`);
          result.warnings.forEach((w) => console.log(`      - ${w}`));
        }

        // Show validation details from Phase 2
        if (result.metadata.validation) {
          const v = result.metadata.validation;
          console.log(`   Tables referenced:  ${v.tablesReferenced.join(', ')}`);
          console.log(`   Columns referenced: ${(v.columnsReferenced ?? []).join(', ')}`);
          console.log(`   Limit applied:      ${v.limitApplied}`);
          if (v.wasRewritten) {
            console.log(`   Original SQL:       ${v.originalSql}`);
          }
        }
      }

      // Always show timing
      console.log(`   Duration: ${result.metadata.durationMs}ms (LLM: ${result.metadata.llm.durationMs}ms)`);

    } catch (err) {
      // ── Infrastructure failures (LLM down, bad inputs) still throw ────────
      console.error(`   ✗ Error [${err.name}]: ${err.message}`);
    }

    console.log('');
  }

  // ── Input error handling (these still throw — they are programmer errors) ──
  console.log('▶  Error handling — invalid dialect');
  try {
    await generateSQL({
      question: 'Show top 5 sectors',
      schemaContext: sectorDowntimeSchema,
      dialect: 'oracle',
    });
  } catch (err) {
    console.log(`   ✓ Caught ${err.name}: ${err.message}`);
  }

  console.log('');
  console.log('▶  Error handling — empty schema');
  try {
    await generateSQL({
      question: 'Show top 5 sectors',
      schemaContext: { tables: [] },
      dialect: 'bigquery',
    });
  } catch (err) {
    console.log(`   ✓ Caught ${err.name}: ${err.message}`);
  }

  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('  Done.');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
};

const indent = (text, spaces) =>
  text.split('\n').map((line) => ' '.repeat(spaces) + line).join('\n');

run().catch((err) => {
  console.error('Unexpected top-level error:', err);
  process.exit(1);
});