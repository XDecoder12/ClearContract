export const RISK_LEVELS = ['LOW', 'MEDIUM', 'HIGH'];

const rank = (level) => RISK_LEVELS.indexOf(level);
const nonblank = (value) => typeof value === 'string' && value.trim().length > 0;
const normalize = (value) => value.replace(/\s+/g, ' ').trim();

// Overlapping sections can quote the same clause. Keep separate categories
// for one clause and separate clauses for one category.
const keyOf = (finding) => JSON.stringify([
  normalize(finding.category).toLowerCase(),
  normalize(finding.evidence)
]);

export function mergeFindings(findings) {
  const unique = new Map();
  for (const finding of findings) {
    const key = keyOf(finding);
    const previous = unique.get(key);
    if (!previous || rank(finding.severity) > rank(previous.severity)) {
      unique.set(key, finding);
    }
  }
  return unique;
}

export function inspectAnalysis(analysis, text) {
  const source = normalize(text);
  const findings = analysis?.darkPatternsFound;
  const valid = [];
  if (!Array.isArray(findings)) {
    return { verified: new Map(), issue: 'Return a darkPatternsFound array.' };
  }

  for (const finding of findings) {
    if (
      nonblank(finding?.category) &&
      nonblank(finding.explanation) &&
      rank(finding.severity) >= 0 &&
      nonblank(finding.evidence) &&
      source.includes(normalize(finding.evidence))
    ) {
      const { category, severity, explanation, evidence } = finding;
      valid.push({ category, severity, explanation, evidence });
    }
  }

  const verified = mergeFindings(valid);
  const { overallRiskLevel, aiSummary } = analysis;
  let issue;
  if (verified.size !== findings.length) {
    issue = 'Return each finding once with a category, severity, explanation and exact source quotation.';
  } else if (!nonblank(aiSummary) || rank(overallRiskLevel) < 0) {
    issue = 'Include a nonempty summary and a valid overall risk level.';
  } else if (!findings.length && overallRiskLevel !== 'LOW') {
    issue = 'A result without findings must have LOW risk.';
  } else if (findings.some((f) => rank(f.severity) > rank(overallRiskLevel))) {
    issue = 'Overall risk must cover the highest individual severity.';
  }

  return { verified, issue };
}

export function checkCoverage(verified, required, exact) {
  for (const [key, finding] of required) {
    const match = verified.get(key);
    if (!match || rank(match.severity) < rank(finding.severity)) {
      return 'Preserve every verified category and quotation without reducing severity.';
    }
    if (exact && match.severity !== finding.severity) {
      return 'Preserve the supplied severities.';
    }
  }
  if (exact && verified.size !== required.size) {
    return 'Only include findings from the supplied list.';
  }
}
