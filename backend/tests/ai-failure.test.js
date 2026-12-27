import { jest } from '@jest/globals';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import User from '../models/User.js';
import ScanResult from '../models/ScanResult.js';

const mockGenerateContent = jest.fn();

const mockModel = {
  generateContent: mockGenerateContent
};

const mockGetGenerativeModel = jest.fn(() => mockModel);

jest.unstable_mockModule('@google/generative-ai', () => ({
  GoogleGenerativeAI: jest.fn(() => ({
    getGenerativeModel: mockGetGenerativeModel
  }))
}));

const { default: app } = await import('../app.js');

let mongoServer;
let authToken;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();

  await mongoose.connect(mongoServer.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();

  if (mongoServer) {
    await mongoServer.stop();
  }
});

beforeEach(async () => {
  await request(app)
    .post('/api/auth/register')
    .send({
      email: 'ai-failure@example.com',
      password: 'TestPassword123!'
    })
    .expect(201);

  const loginResponse = await request(app)
    .post('/api/auth/login')
    .send({
      email: 'ai-failure@example.com',
      password: 'TestPassword123!'
    })
    .expect(200);

  authToken = loginResponse.body.token;

  mockGenerateContent.mockReset();
  mockGetGenerativeModel.mockClear();
});

afterEach(async () => {
  await User.deleteMany({});
  await ScanResult.deleteMany({});

  authToken = null;
});

describe('AI failure handling', () => {
  test('rejects repeated malformed JSON without saving', async () => {
    mockGenerateContent.mockResolvedValue({
      response: { text: () => 'this is not valid JSON' }
    });

    await analyze().expect(502);
    expect(mockGenerateContent).toHaveBeenCalledTimes(2);
    expect(await ScanResult.countDocuments()).toBe(0);
  });

  test.each([
    ['fabricated', 'A hidden fee of INR 5000 applies.'],
    ['missing', undefined],
    ['non-string', null],
    ['blank', '   ']
  ])('rejects %s evidence after correction without saving', async (_, evidence) => {
    const contractText =
      'The customer may cancel their membership at any time.';

    const invalidAnalysis = {
      overallRiskLevel: 'HIGH',
      aiSummary: 'A risk was detected.',
      darkPatternsFound: [
        {
          category: 'Hidden Fee',
          severity: 'HIGH',
          explanation: 'An additional charge applies.',
          evidence
        }
      ]
    };

    mockGenerateContent
      .mockResolvedValueOnce({
        response: {
          text: () => JSON.stringify(invalidAnalysis)
        }
      })
      .mockResolvedValueOnce({
        response: {
          text: () => JSON.stringify(invalidAnalysis)
        }
      });

    const response = await request(app)
      .post('/api/ai/analyze')
      .set('Authorization', `Bearer ${authToken}`)
      .send({ contractText })
      .expect(502);

    expect(response.body.code).toBe('ANALYSIS_INCOMPLETE');

    expect(mockGenerateContent).toHaveBeenCalledTimes(2);

    const correctionPrompt =
      mockGenerateContent.mock.calls[1][0];

    expect(correctionPrompt).toContain(
      'EVIDENCE CORRECTION REQUIRED'
    );

    expect(await ScanResult.countDocuments()).toBe(0);
  });


  test('retries a temporary Gemini failure and succeeds', async () => {
    const chunkAnalysis = {
      overallRiskLevel: 'MEDIUM',
      darkPatternsFound: [
        {
          severity: 'MEDIUM',
          category: 'Automatic Renewal',
          evidence: 'The subscription renews automatically.',
          explanation:
            'The subscription renews automatically.'
        }
      ],
      aiSummary:
        'The contract contains automatic renewal.'
    };

    const synthesis = {
      overallRiskLevel: 'MEDIUM',
      darkPatternsFound: [
        {
          severity: 'MEDIUM',
          category: 'Automatic Renewal',
          evidence: 'The subscription renews automatically.',
          explanation:
            'The subscription renews automatically.'
        }
      ],
      aiSummary:
        'The contract contains automatic renewal.'
    };

    const temporaryError = Object.assign(
      new Error('Gemini temporarily unavailable'),
      { status: 503 }
    );

    mockGenerateContent
      .mockRejectedValueOnce(temporaryError)
      .mockResolvedValueOnce({
        response: {
          text: () => JSON.stringify(chunkAnalysis)
        }
      })
      .mockResolvedValueOnce({
        response: {
          text: () => JSON.stringify(synthesis)
        }
      });

    const response = await request(app)
      .post('/api/ai/analyze')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        contractText: 'The subscription renews automatically.'
      })
      .expect(200);

    expect(response.body.success).toBe(true);
    expect(response.body.analysis).toEqual(
      synthesis
    );

    expect(mockGenerateContent).toHaveBeenCalledTimes(3);

    const scanCount = await ScanResult.countDocuments();

    expect(scanCount).toBe(1);
  });

  test('does not retry a non-retryable Gemini failure', async () => {
    const permanentError = Object.assign(
      new Error('Gemini request rejected'),
      { status: 400 }
    );

    mockGenerateContent.mockRejectedValueOnce(
      permanentError
    );

    const response = await request(app)
      .post('/api/ai/analyze')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        contractText: 'This is a test contract.'
      })
      .expect(500);

    expect(response.body.error).toBe(
      'Failed to analyze the contract.'
    );

    expect(mockGenerateContent).toHaveBeenCalledTimes(1);

    const scanCount = await ScanResult.countDocuments();

    expect(scanCount).toBe(0);
  });
});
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

function analyze(contractText = contract) {
  return request(app)
    .post('/api/ai/analyze')
    .set('Authorization', `Bearer ${authToken}`)
    .send({ contractText });
}

function reply(...responses) {
  for (const value of responses) {
    mockGenerateContent.mockResolvedValueOnce({
      response: { text: () => JSON.stringify(value) }
    });
  }
}

async function expectIncomplete(calls) {
  const { body } = await analyze().expect(502);
  expect(body.code).toBe('ANALYSIS_INCOMPLETE');
  expect(body.error).toMatch(/incomplete/i);
  expect(body.analysis).toBeUndefined();
  expect(mockGenerateContent).toHaveBeenCalledTimes(calls);
  expect(await ScanResult.countDocuments()).toBe(0);
}

describe('Analysis consistency', () => {
  test('accepts a genuinely empty analysis', async () => {
    reply(clear, clear);
    const { body } = await analyze('You may cancel freely.').expect(200);
    expect(body.analysis).toEqual(clear);
  });

  test('retries an empty synthesis and saves the recovered result once', async () => {
    reply(high, clear, high);
    const { body } = await analyze().expect(200);
    expect(body.analysis).toEqual(high);
    expect(mockGenerateContent).toHaveBeenCalledTimes(3);
    expect(await ScanResult.countDocuments()).toBe(1);
  });

  test.each([
    ['all findings dropped', clear],
    ['one finding dropped', high],
    ['overall downgrade', { ...high, overallRiskLevel: 'LOW', darkPatternsFound: [renewal, fee] }],
    ['severity downgrade', { ...high, darkPatternsFound: [{ ...renewal, severity: 'LOW' }, fee] }],
    ['duplicated finding', { ...high, darkPatternsFound: [renewal, renewal] }],
    ['changed category', { ...high, darkPatternsFound: [{ ...renewal, category: 'Other' }, fee] }]
  ])('rejects inconsistent synthesis after correction — %s', async (_, invalid) => {
    reply({ ...high, darkPatternsFound: [renewal, fee] }, invalid, invalid);
    await expectIncomplete(3);
  });

  test('cannot erase all findings to correct a fabricated quotation', async () => {
    reply({ ...high, darkPatternsFound: [{ ...renewal, evidence: 'Invented.' }] }, clear);
    await expectIncomplete(2);
  });

  test('cannot discard a verified finding while correcting another', async () => {
    reply(
      { ...high, darkPatternsFound: [renewal, { ...fee, evidence: 'Invented.' }] },
      { ...high, darkPatternsFound: [fee] }
    );
    await expectIncomplete(2);
  });

  test('merges overlap using the stronger severity and normalized whitespace', async () => {
    const text = 'x'.repeat(11600) + ' ' + contract + ' ' + 'y'.repeat(600);
    const weaker = {
      ...high,
      overallRiskLevel: 'MEDIUM',
      darkPatternsFound: [{ ...renewal, severity: 'MEDIUM', evidence: 'Renewal  costs $120.' }]
    };
    reply(weaker, high, high);
    const { body } = await analyze(text).expect(200);
    expect(body.analysis).toEqual(high);
    expect(mockGenerateContent).toHaveBeenCalledTimes(3);
  });

  test('rejects repeated blank summaries', async () => {
    const invalid = { ...clear, aiSummary: ' ' };
    reply(invalid, invalid);
    await expectIncomplete(2);
  });
});
