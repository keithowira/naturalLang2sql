// src/sql/sqlParser.js
// Single responsibility: parse and validate the raw LLM text response into a SQL string.
// Separated from generateSQL.js so it can be tested independently and replaced easily
// (e.g., if the response format changes in a future model version).

// ── SQL keyword blocklist ─────────────────────────────────────────────────────
// These are the write/destructive keywords we must never allow to reach an executor.
// This is a first-pass safety check. Phase 2 will add full AST-based validation.
const FORBIDDEN_KEYWORDS = [
  /\bINSERT\b/i,
  /\bUPDATE\b/i,
  /\bDELETE\b/i,
  /\bALTER\b/i,
  /\bCREATE\b/i,
  /\bDROP\b/i,
  /\bTRUNCATE\b/i,
  /\bGRANT\b/i,
  /\bREVOKE\b/i,
  /\bEXEC\b/i,
  /\bEXECUTE\b/i,
];

/**
 * Parses the raw LLM response string into a validated SQL string.
 *
 * @param {string} rawResponse - Raw text returned by the LLM.
 * @returns {{ sql: string }} Object with the validated SQL string (may be empty string).
 * @throws {SQLParseError} If the response is not parseable or contains forbidden keywords.
 */
export const parseSQLResponse = (rawResponse) => {
  if (!rawResponse || typeof rawResponse !== 'string') {
    throw new SQLParseError('LLM returned an empty or non-string response.');
  }

  // ── Step 1: Strip markdown code fences if the LLM ignored our JSON-only instruction ──
  // Some models wrap JSON in ```json ... ``` despite being told not to.
  const cleaned = stripMarkdownFences(rawResponse.trim());

  // ── Step 2: Parse JSON ─────────────────────────────────────────────────────
  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new SQLParseError(
      `LLM response is not valid JSON. Raw response: "${truncate(rawResponse, 200)}"`
    );
  }

  // ── Step 3: Validate shape ─────────────────────────────────────────────────
  if (typeof parsed.sql !== 'string') {
    throw new SQLParseError(
      `LLM response JSON does not contain a "sql" string field. Got: ${JSON.stringify(parsed)}`
    );
  }

  const sql = parsed.sql.trim();

  // ── Step 4: Empty SQL is valid (question unanswerable by schema) ───────────
  if (sql === '') {
    return { sql: '' };
  }

  // ── Step 5: Blocklist check ────────────────────────────────────────────────
  // Guard against a compromised or jailbroken LLM response.
  // Full AST validation is deferred to Phase 2.
  const forbiddenMatch = FORBIDDEN_KEYWORDS.find((pattern) => pattern.test(sql));
  if (forbiddenMatch) {
    throw new SQLParseError(
      `Generated SQL contains a forbidden keyword (${forbiddenMatch.source}). ` +
      'Only SELECT queries are allowed.'
    );
  }

  // ── Step 6: Must start with SELECT ────────────────────────────────────────
  if (!/^\s*SELECT\b/i.test(sql)) {
    throw new SQLParseError(
      `Generated SQL does not start with SELECT. Got: "${truncate(sql, 100)}"`
    );
  }

  return { sql };
};

// ── Helpers ───────────────────────────────────────────────────────────────────
const stripMarkdownFences = (text) => {
  // Handles ```json ... ``` and ``` ... ``` wrappers
  return text
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
};

const truncate = (str, maxLen) =>
  str.length > maxLen ? str.slice(0, maxLen) + '...' : str;

// ── Custom Error ─────────────────────────────────────────────────────────────
export class SQLParseError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SQLParseError';
  }
}
