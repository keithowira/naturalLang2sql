// src/schema/schemaRanker.js
// Ranks and filters schema tables by relevance to a natural language question.
//
// This module is used when a tenant has a large schema (many tables) and we
// need to decide which tables to inject into the LLM prompt. It provides a
// simple keyword-based relevance scorer that works without any external dependencies.
//
// In Phase 2, this is used to shrink the schema context sent to the LLM,
// reducing token usage and improving SQL generation accuracy.
//
// [FUTURE PHASE 4] — Replace keyword scoring with vector embedding similarity.
//                    The interface (rankTables) stays the same.
// [FUTURE PHASE 5] — Filter by tenant-level table access policy before ranking.

/**
 * Ranks schema tables by relevance to a natural language question.
 * Returns tables sorted by score (descending), optionally capped at topK.
 *
 * @param {Object} params
 * @param {Object} params.schemaContext - Full schema definition.
 * @param {string} params.question      - Natural language question.
 * @param {number} [params.topK=10]     - Maximum number of tables to return.
 *
 * @returns {Object} Filtered schema context with ranked tables.
 *
 * @example
 * rankTables({
 *   schemaContext: { tables: [{ tableName: 'orders', ... }, { tableName: 'users', ... }] },
 *   question: 'Show me order revenue this week',
 *   topK: 3
 * })
 * // Returns { tables: [{ tableName: 'orders', ... }] }
 */
export const rankTables = ({ schemaContext, question, topK = 10 }) => {
  if (!schemaContext?.tables || schemaContext.tables.length === 0) {
    return schemaContext;
  }

  // If schema is small enough, return all tables (no ranking needed)
  if (schemaContext.tables.length <= topK) {
    return schemaContext;
  }

  const tokens = tokenize(question);

  const scored = schemaContext.tables.map((table) => ({
    table,
    score: scoreTable(table, tokens),
  }));

  // Sort descending by score; maintain original order for ties
  scored.sort((a, b) => b.score - a.score);

  const topTables = scored.slice(0, topK).map((s) => s.table);

  return { ...schemaContext, tables: topTables };
};

// ── Scoring ───────────────────────────────────────────────────────────────────
/**
 * Scores a table's relevance to a set of query tokens.
 * Checks table name and all column names + descriptions.
 */
const scoreTable = (table, queryTokens) => {
  let score = 0;
  const tableTokens = tokenize(table.tableName);

  // Table name match is highest signal
  score += countMatches(tableTokens, queryTokens) * 3;

  // Column name matches
  for (const col of table.columns ?? []) {
    const colTokens = tokenize(col.name);
    score += countMatches(colTokens, queryTokens) * 2;

    // Column description match (lower weight)
    if (col.description) {
      const descTokens = tokenize(col.description);
      score += countMatches(descTokens, queryTokens) * 1;
    }
  }

  return score;
};

// Count how many tokens from set A appear in set B
const countMatches = (setA, setB) => {
  let count = 0;
  for (const token of setA) {
    if (setB.has(token)) count++;
  }
  return count;
};

// Tokenize: lowercase, split on non-alphanumeric, filter stop words and short tokens
const STOP_WORDS = new Set([
  'the', 'a', 'an', 'in', 'on', 'at', 'to', 'for', 'of', 'and',
  'or', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would',
  'can', 'could', 'should', 'may', 'might', 'shall', 'must',
  'show', 'get', 'give', 'list', 'find', 'what', 'which', 'how',
  'me', 'my', 'i', 'we', 'you', 'it', 'its', 'this', 'that',
]);

const tokenize = (text) => {
  if (!text) return new Set();
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length > 2 && !STOP_WORDS.has(t))
  );
};