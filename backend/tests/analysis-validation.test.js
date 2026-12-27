import { inspectAnalysis, mergeFindings, checkCoverage } from '../services/analysisValidation.js';

const renewal = {
  category: 'Renewal',
  severity: 'HIGH',
  evidence: 'Renewal costs $120.',
  explanation: 'The subscription automatically renews for $120.'
};
const fee = {
  category: 'Fee',
  severity: 'MEDIUM',
  evidence: 'Cancellation costs $10.',
  explanation: 'Cancelling incurs a fee.'
};
const contract = renewal.evidence + ' ' + fee.evidence;
const high = {
  overallRiskLevel: 'HIGH',
  aiSummary: 'Renewal costs $120.',
  darkPatternsFound: [renewal]
};
const clear = {
  overallRiskLevel: 'LOW',
  aiSummary: 'No risks identified.',
  darkPatternsFound: []
};

describe('New analysis response validation', () => {
  test.each([
    ['missing risk', { ...clear, overallRiskLevel: undefined }],
    ['empty summary', { ...clear, aiSummary: '  ' }],
    ['empty high risk', { ...clear, overallRiskLevel: 'HIGH' }],
    ['missing severity', { ...high, darkPatternsFound: [{ ...renewal, severity: undefined }] }],
    ['blank category', { ...high, darkPatternsFound: [{ ...renewal, category: ' ' }] }],
    ['blank explanation', { ...high, darkPatternsFound: [{ ...renewal, explanation: ' ' }] }],
    ['invalid risk', { ...high, overallRiskLevel: 'EXTREME' }],
    ['invalid severity', { ...high, darkPatternsFound: [{ ...renewal, severity: 'NONE' }] }],
    ['null finding', { ...high, darkPatternsFound: [null] }],
    ['missing array', { ...high, darkPatternsFound: undefined }]
  ])('rejects %s', (_, invalid) => {
    expect(inspectAnalysis(invalid, contract).issue).toBeTruthy();
  });
});

describe('Section consolidation', () => {
  test('keeps different quotes in one category and different categories for one quote', () => {
    const items = [
      renewal,
      { ...renewal, evidence: 'Renewal costs $150 after year two.' },
      { ...renewal, category: 'Automatic charge' }
    ];
    expect([...mergeFindings(items).values()]).toEqual(items);
  });

  test('does not introduce a new finding during synthesis even with a real quote', () => {
    const required = mergeFindings([renewal]);
    const extra = mergeFindings([renewal, fee]);
    expect(checkCoverage(extra, required, true)).toBeTruthy();
  });

  test('keeps the stronger finding regardless of section order', () => {
    const weaker = { ...renewal, category: 'renewal', severity: 'LOW' };
    for (const items of [[weaker, renewal], [renewal, weaker]]) {
      expect([...mergeFindings(items).values()]).toEqual([renewal]);
    }
  });
});
