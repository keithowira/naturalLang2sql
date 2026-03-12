const BQ_USD_PER_TB = 5.00;
const BYTES_PER_TB  = 1_099_511_627_776;

const DEFAULTS = { maxCostUsd: 1.00, maxBytes: 10 * 1024 ** 3 };

export const estimateQueryCost = ({ sql, dialect, policy = {} }) => {
  const { maxCostUsd, maxBytes } = { ...DEFAULTS, ...policy };

  try {
    return dialect === 'bigquery'
      ? estimateBigQuery(sql, maxCostUsd, maxBytes)
      : estimateComplexity(sql, dialect);
  } catch (err) {
    return { approved: true, estimatedCostUsd: null, riskLevel: 'UNKNOWN' };
  }
};

const estimateBigQuery = (sql, maxCostUsd, maxBytes) => {
  const upper   = sql.toUpperCase();
  const joins   = (upper.match(/\bJOIN\b/g)  ?? []).length;
  const filters = (upper.match(/\bWHERE\b/g) ?? []).length;
  const limit   = extractLimit(sql) ?? 1000;
  const grouped = /\bGROUP BY\b/i.test(sql);

  let bytes = 500 * 1024 ** 2;
  bytes *= 2 ** joins;
  bytes /= 2 ** filters;
  if (!grouped) bytes *= Math.min(1, limit / 1000);

  const estimatedCostUsd      = parseFloat(((bytes / BYTES_PER_TB) * BQ_USD_PER_TB).toFixed(6));
  const estimatedBytesScanned = Math.round(bytes);
  const riskLevel             = costRisk(estimatedCostUsd);
  const approved              = estimatedCostUsd <= maxCostUsd && bytes <= maxBytes;

  return {
    approved,
    estimatedCostUsd,
    estimatedBytesScanned,
    riskLevel,
    ...(approved ? {} : { reason: `Estimated $${estimatedCostUsd} exceeds the $${maxCostUsd} limit` }),
  };
};

const estimateComplexity = (sql, dialect) => {
  const upper   = sql.toUpperCase();
  const joins   = (upper.match(/\bJOIN\b/g) ?? []).length;
  const noWhere = !/\bWHERE\b/.test(upper);
  const limit   = extractLimit(sql) ?? 1000;

  let score = joins * 2;
  if (noWhere)     score += 2;
  if (limit > 500) score += 1;
  if (limit > 5000) score += 2;

  const riskLevel = score >= 5 ? 'HIGH' : score >= 2 ? 'MEDIUM' : 'LOW';

  return {
    approved:         riskLevel !== 'HIGH',
    estimatedCostUsd: null,
    riskLevel,
    ...(riskLevel === 'HIGH' ? { reason: 'High complexity — review JOINs and missing WHERE clause' } : {}),
  };
};

const extractLimit = (sql) => {
  const m = sql.match(/\bLIMIT\s+(\d+)/i);
  return m ? parseInt(m[1], 10) : null;
};

const costRisk = (usd) => usd > 0.50 ? 'HIGH' : usd > 0.05 ? 'MEDIUM' : 'LOW';