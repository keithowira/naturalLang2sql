// src/execution/adapters/bigqueryAdapter.js
// Query execution adapter for Google BigQuery.
//
// CONNECTION MODEL:
//   BigQuery uses HTTP/REST — no persistent TCP connection pool.
//   Authentication via Service Account JSON (keyFilename or credentials object)
//   or Application Default Credentials (ADC) for GCP-hosted deployments.
//
// TIMEOUT STRATEGY:
//   BQ jobs have a native jobTimeoutMs parameter. We set this to
//   (executionConfig.timeoutMs - 2000) to leave 2s for job cancellation
//   before our outer Promise.race timeout fires.
//
// EXPECTED connectionConfig shape:
//   {
//     projectId:    string,          // GCP project ID — required
//     dataset?:     string,          // Default dataset (optional)
//     location?:    string,          // e.g. 'US', 'EU' (optional)
//     keyFilename?: string,          // Path to service account JSON
//     credentials?: object,          // Inline service account credentials object
//     // If neither keyFilename nor credentials is set, uses ADC
//   }
//
// [FUTURE PHASE 4] — Return job.metadata.statistics.totalBytesProcessed for cost estimation.
// [FUTURE PHASE 6] — Emit BQ job ID and slot usage to observability.

import { getBigQueryClient } from '../connectionPool.js';
import { normalizeBigQueryResult } from '../resultNormalizer.js';
import { classifyError, ExecutionError, ERROR_TYPES } from '../executionErrors.js';
import { DEFAULT_EXECUTION_CONFIG } from '../../config/executionConfig.js';

/**
 * Executes a validated SQL query against BigQuery.
 *
 * @param {string} sql                - Validated SQL from prepareSQL().
 * @param {Object} connectionConfig   - BigQuery connection configuration.
 * @param {Object} [executionConfig]  - Execution settings (timeout, maxRows).
 *
 * @returns {Promise<NormalizedResult & { jobId?: string, bytesProcessed?: string }>}
 * @throws {ExecutionError} On any query failure after classification.
 */
export const execute = async (sql, connectionConfig, executionConfig = DEFAULT_EXECUTION_CONFIG) => {
  const startTime = Date.now();

  let client;
  try {
    client = await getBigQueryClient(connectionConfig);
  } catch (err) {
    throw err instanceof ExecutionError ? err : classifyError(err, 'bigquery');
  }

  // Native BQ job timeout — slightly shorter than our wall-clock limit
  // so BQ can cancel cleanly before we race-reject
  const jobTimeoutMs = Math.max(1000, executionConfig.timeoutMs - 2000);

  const queryOptions = {
    query:          sql,
    useLegacySql:   false,   // Standard SQL only
    jobTimeoutMs,
    // Default dataset/location from connection config if provided
    ...(connectionConfig.dataset  ? { defaultDataset: { datasetId: connectionConfig.dataset, projectId: connectionConfig.projectId } } : {}),
    ...(connectionConfig.location ? { location: connectionConfig.location } : {}),
  };

  let rows, jobResponse;
  try {
    // createQueryJob + getQueryResults gives us job metadata (bytes processed, job ID)
    const [job] = await client.createQueryJob(queryOptions);

    // [FUTURE PHASE 4] — job.id is the BQ job ID; capture for cost estimation
    const jobId = job.id;

    // getQueryResults polls until job completes or timeouts
    const [resultRows, , responseMetadata] = await job.getQueryResults({
      maxResults: executionConfig.maxRows + 1, // +1 to detect truncation
      timeoutMs:  jobTimeoutMs,
    });

    rows        = resultRows;
    jobResponse = responseMetadata;

    const execMs = Date.now() - startTime;
    const schema = jobResponse?.schema?.fields ?? [];

    // [FUTURE PHASE 4] — Extract bytes for cost estimation:
    // const bytesProcessed = job.metadata?.statistics?.totalBytesProcessed;

    return {
      ...normalizeBigQueryResult(rows, schema, execMs, executionConfig.maxRows),
      // Pass through for Phase 4 cost estimation
      _jobId:           job.id,
      _bytesProcessed:  job.metadata?.statistics?.totalBytesProcessed ?? null,
    };

  } catch (err) {
    if (err instanceof ExecutionError) throw err;
    throw classifyError(err, 'bigquery');
  }
};