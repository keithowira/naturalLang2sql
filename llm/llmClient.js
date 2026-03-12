// src/llm/llmClient.js
// Single responsibility: send a prompt to the LLM and return the raw text response.
// This module knows nothing about SQL or schema — it only speaks to the LLM API.
//
// Design decisions:
// - Provider abstraction: supports Anthropic and OpenAI via the same interface.
//   Switching providers is an env var change, not a code change.
// - Deterministic settings: temperature=0, low top_p — critical for consistent SQL output.
// - Retry logic: exponential backoff on transient 5xx errors only.
//   Rate limit (429) and auth errors (401/403) are NOT retried — they require human action.
// - Future phases: add tenant-level model routing, request logging, and token counting here.

import Anthropic from '@anthropic-ai/sdk';
import { ACTIVE_PROVIDER, getProviderConfig } from '../config/llmConfig.js';

// ── Retry configuration ────────────────────────────────────────────────────────
const MAX_RETRIES = 2;
const RETRY_BASE_DELAY_MS = 500; // doubles each attempt: 500ms, 1000ms

// HTTP status codes that indicate a transient server-side error worth retrying
const RETRYABLE_STATUS_CODES = new Set([500, 502, 503, 504]);

/**
 * Sends a prompt to the configured LLM and returns the raw text response.
 *
 * @param {Object} params
 * @param {string} params.systemPrompt - The system/instruction prompt.
 * @param {string} params.userPrompt   - The user-turn content.
 *
 * @returns {Promise<string>} Raw text content of the LLM response.
 * @throws {LLMClientError} On non-retryable API errors or exhausted retries.
 */
export const callLLM = async ({ systemPrompt, userPrompt }) => {
  if (ACTIVE_PROVIDER === 'anthropic') {
    return callAnthropic({ systemPrompt, userPrompt });
  }
  if (ACTIVE_PROVIDER === 'openai') {
    return callOpenAI({ systemPrompt, userPrompt });
  }
  throw new LLMClientError(`Unsupported LLM_PROVIDER: "${ACTIVE_PROVIDER}"`);
};

// ── Anthropic implementation ──────────────────────────────────────────────────
const callAnthropic = async ({ systemPrompt, userPrompt }) => {
  const config = getProviderConfig();

  // SDK is initialised here (not at module load) so tests can mock the env cleanly
  const client = new Anthropic({
    apiKey: process.env.ANTHROPIC_API_KEY,
  });

  return withRetry(async () => {
    const response = await client.messages.create({
      model: config.model,
      max_tokens: config.maxTokens,
      temperature: config.temperature,
      system: systemPrompt,
      messages: [{ role: 'user', content: userPrompt }],
    });

    // Anthropic returns an array of content blocks; we need the first text block
    const textBlock = response.content.find((block) => block.type === 'text');
    if (!textBlock) {
      throw new LLMClientError('Anthropic response contained no text block.');
    }
    return textBlock.text;
  });
};

// ── OpenAI implementation ─────────────────────────────────────────────────────
// Kept as a stub — requires `openai` package: npm install openai
const callOpenAI = async ({ systemPrompt, userPrompt }) => {
  // Dynamic import: keeps openai package optional (only needed if provider=openai)
  let OpenAI;
  try {
    ({ default: OpenAI } = await import('openai'));
  } catch {
    throw new LLMClientError(
      'OpenAI provider selected but "openai" package is not installed. Run: npm install openai'
    );
  }

  const config = getProviderConfig();
  const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  console.log(userPrompt)
  return withRetry(async () => {
    const response = await client.chat.completions.create({
      model: config.model,
      max_tokens: config.maxTokens,
      temperature: config.temperature,
      top_p: config.topP,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user',   content: userPrompt },
      ],
    });

    const content = response.choices?.[0]?.message?.content;
    if (!content) {
      throw new LLMClientError('OpenAI response contained no message content.');
    }
    console.log (content)
    return content;

  });
};

// ── Retry wrapper ─────────────────────────────────────────────────────────────
/**
 * Executes an async function with exponential backoff retries.
 * Only retries on transient server-side errors (5xx).
 * Immediately rethrows auth errors, rate limits, and non-HTTP errors.
 *
 * @param {Function} fn - Async function to execute.
 * @returns {Promise<*>} Result of fn on success.
 */
const withRetry = async (fn) => {
  let lastError;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;

      const statusCode = err.status ?? err.statusCode ?? err.response?.status;

      // Don't retry auth or rate limit errors — they require operator action
      if (statusCode === 401 || statusCode === 403) {
        throw new LLMClientError(
          `LLM API authentication failed (${statusCode}). Check your API key.`,
          { cause: err }
        );
      }
      if (statusCode === 429) {
        throw new LLMClientError(
          'LLM API rate limit exceeded. Implement request throttling before retrying.',
          { cause: err }
        );
      }

      // Only retry on known transient errors
      if (!RETRYABLE_STATUS_CODES.has(statusCode) && attempt === 0) {
        // If it's not a known HTTP error and not a network error, don't retry
        const isNetworkError = err.code === 'ECONNRESET' || err.code === 'ETIMEDOUT' || err.code === 'ENOTFOUND';
        if (!isNetworkError) {
          throw new LLMClientError(`LLM API error: ${err.message}`, { cause: err });
        }
      }

      if (attempt < MAX_RETRIES) {
        const delay = RETRY_BASE_DELAY_MS * Math.pow(2, attempt);
        await sleep(delay);
      }
    }
  }

  throw new LLMClientError(
    `LLM API failed after ${MAX_RETRIES + 1} attempts. Last error: ${lastError?.message}`,
    { cause: lastError }
  );
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ── Custom Error ─────────────────────────────────────────────────────────────
export class LLMClientError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'LLMClientError';
  }
}
