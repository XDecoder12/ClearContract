
import { jest } from '@jest/globals';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import User from '../models/User.js';
import ScanResult from '../models/ScanResult.js';

// Mock Gemini API calls.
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
let userId;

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
  // Register a test user.
  await request(app)
    .post('/api/auth/register')
    .send({
      email: 'ai-success@example.com',
      password: 'TestPassword123!'
    })
    .expect(201);

  // Authenticate the test user.
  const loginResponse = await request(app)
    .post('/api/auth/login')
    .send({
      email: 'ai-success@example.com',
      password: 'TestPassword123!'
    })
    .expect(200);

  authToken = loginResponse.body.token;
  userId = loginResponse.body.userId;

  mockGenerateContent.mockReset();
  mockGetGenerativeModel.mockClear();
});

afterEach(async () => {
  await User.deleteMany({});
  await ScanResult.deleteMany({});

  authToken = null;
  userId = null;
});

describe('Successful AI analysis', () => {
  // TEST 1: Existing multi-chunk analysis behavior.
  test('analyzes a multi-chunk contract and saves one scan result', async () => {
    const chunkAnalysis = {
      overallRiskLevel: 'MEDIUM',
      darkPatternsFound: [
        {
          category: 'Automatic Renewal',
          severity: 'MEDIUM',
          evidence: 'Automatic renewal clause.',
          explanation:
            'The contract automatically renews unless the user cancels before the renewal date.'
        }
      ],
      aiSummary:
        'The contract contains an automatic renewal condition.'
    };

    const secondChunkAnalysis = {
      overallRiskLevel: 'MEDIUM',
      darkPatternsFound: [
        {
          category: 'Cancellation Barrier',
          severity: 'MEDIUM',
          evidence: 'Cancellation procedure clause.',
          explanation:
            'The cancellation process requires the user to take an additional step before the subscription can end.'
        }
      ],
      aiSummary:
        'The cancellation process may make ending the subscription less straightforward.'
    };

    const synthesis = {
      overallRiskLevel: 'MEDIUM',
      darkPatternsFound: [
        {
          category: 'Automatic Renewal',
          severity: 'MEDIUM',
          evidence: 'Automatic renewal clause.',
          explanation:
            'The subscription renews automatically unless cancelled before the renewal date.'
        },
        {
          category: 'Cancellation Barrier',
          severity: 'MEDIUM',
          evidence: 'Cancellation procedure clause.',
          explanation:
            'The cancellation process includes an additional step that may make ending the subscription less straightforward.'
        }
      ],
      aiSummary:
        'The contract includes automatic renewal and a potentially difficult cancellation process.'
    };

    // Two contract chunks followed by one synthesis response.
    mockGenerateContent
      .mockResolvedValueOnce({
        response: {
          text: () => JSON.stringify(chunkAnalysis)
        }
      })
      .mockResolvedValueOnce({
        response: {
          text: () => JSON.stringify(secondChunkAnalysis)
        }
      })
      .mockResolvedValueOnce({
        response: {
          text: () => JSON.stringify(synthesis)
        }
      });

    const contractText =
      'Automatic renewal clause. '.repeat(460) +
      '\n' +
      'Cancellation procedure clause. '.repeat(100);

    const response = await request(app)
      .post('/api/ai/analyze')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        contractText,
        sourceUrl: 'https://example.com/terms?private=123#fragment'
      })
      .expect(200);

    expect(response.body.success).toBe(true);
    expect(response.body.scanId).toBeDefined();

    expect(response.body.analysis).toEqual(synthesis);

    expect(mockGetGenerativeModel).toHaveBeenCalledTimes(1);

    expect(mockGetGenerativeModel).toHaveBeenCalledWith({
      model: 'gemini-3.5-flash-lite',
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema: expect.any(Object)
      }
    });

    expect(mockGenerateContent).toHaveBeenCalledTimes(3);

    const savedScan = await ScanResult.findById(
      response.body.scanId
    ).lean();

    expect(savedScan).not.toBeNull();

    expect(savedScan.userId.toString()).toBe(
      userId.toString()
    );

    expect(savedScan.sourceUrl).toBe(
      'https://example.com'
    );

    expect(savedScan).not.toHaveProperty('originalText');

    expect(
      savedScan.darkPatternsFound.map(
        ({ category, explanation, severity, evidence }) => ({
          category,
          explanation,
          severity,
          evidence
        })
      )
    ).toEqual(synthesis.darkPatternsFound);

    expect(savedScan.aiSummary).toBe(
      synthesis.aiSummary
    );
  });

  // TEST 2: Enhanced risk classification and evidence persistence.
  test('saves and returns risk levels with supporting evidence', async () => {
    const contractText =
      'The membership automatically renews unless cancelled.';

    const analysis = {
      overallRiskLevel: 'MEDIUM',
      aiSummary:
        'The contract contains an automatic renewal clause.',
      darkPatternsFound: [
        {
          category: 'Automatic Renewal',
          severity: 'MEDIUM',
          explanation:
            'The membership continues unless the customer cancels.',
          evidence:
            'The membership automatically renews unless cancelled.'
        }
      ]
    };

    // One chunk analysis followed by synthesis.
    mockGenerateContent
      .mockResolvedValueOnce({
        response: {
          text: () => JSON.stringify(analysis)
        }
      })
      .mockResolvedValueOnce({
        response: {
          text: () => JSON.stringify(analysis)
        }
      });

    const response = await request(app)
      .post('/api/ai/analyze')
      .set('Authorization', `Bearer ${authToken}`)
      .send({ contractText })
      .expect(200);

    expect(response.body.success).toBe(true);
    expect(response.body.scanId).toBeDefined();

    expect(response.body.analysis).toEqual(analysis);

    expect(mockGenerateContent).toHaveBeenCalledTimes(2);

    const savedScan = await ScanResult.findById(
      response.body.scanId
    ).lean();

    expect(savedScan).not.toBeNull();

    expect(savedScan.overallRiskLevel).toBe('MEDIUM');

    expect(savedScan.aiSummary).toBe(
      analysis.aiSummary
    );

    expect(savedScan.darkPatternsFound).toHaveLength(1);

    expect(savedScan.darkPatternsFound[0].category).toBe(
      'Automatic Renewal'
    );

    expect(savedScan.darkPatternsFound[0].severity).toBe(
      'MEDIUM'
    );

    expect(savedScan.darkPatternsFound[0].explanation).toBe(
      analysis.darkPatternsFound[0].explanation
    );

    expect(savedScan.darkPatternsFound[0].evidence).toBe(
      analysis.darkPatternsFound[0].evidence
    );

    expect(savedScan).not.toHaveProperty('originalText');
  });

  // TEST 3: Accept evidence when only whitespace differs.
  test('accepts supporting evidence with normalized whitespace', async () => {
    const contractText =
      'The subscription automatically renews\n' +
      'on a monthly basis unless cancelled.';

    const analysis = {
      overallRiskLevel: 'MEDIUM',
      aiSummary:
        'The subscription renews automatically.',
      darkPatternsFound: [
        {
          category: 'Automatic Renewal',
          severity: 'MEDIUM',
          explanation:
            'The customer must cancel to prevent renewal.',
          evidence:
            'The subscription automatically renews on a monthly basis unless cancelled.'
        }
      ]
    };

    // Gemini may replace a newline with a space in its quotation.
    mockGenerateContent
      .mockResolvedValueOnce({
        response: {
          text: () => JSON.stringify(analysis)
        }
      })
      .mockResolvedValueOnce({
        response: {
          text: () => JSON.stringify(analysis)
        }
      });

    const response = await request(app)
      .post('/api/ai/analyze')
      .set('Authorization', `Bearer ${authToken}`)
      .send({ contractText })
      .expect(200);

    expect(response.body.success).toBe(true);
    expect(response.body.scanId).toBeDefined();

    expect(response.body.analysis.overallRiskLevel).toBe(
      'MEDIUM'
    );

    expect(
      response.body.analysis.darkPatternsFound[0].evidence
    ).toBe(analysis.darkPatternsFound[0].evidence);

    expect(mockGenerateContent).toHaveBeenCalledTimes(2);

    const savedScan = await ScanResult.findById(
      response.body.scanId
    ).lean();

    expect(savedScan).not.toBeNull();

    expect(savedScan.overallRiskLevel).toBe('MEDIUM');

    // Save Gemini's evidence as returned.
    // Do not compare it directly with the original multiline text.
    expect(savedScan.darkPatternsFound[0].evidence).toBe(
      analysis.darkPatternsFound[0].evidence
    );

    // Preserve the original contract separately.
    expect(savedScan).not.toHaveProperty('originalText');
  });
  test('recovers from invalid chunk evidence and saves a verified scan', async () => {
    const contractText =
      'The subscription automatically renews unless cancelled.';

    const invalidAnalysis = {
      overallRiskLevel: 'MEDIUM',
      aiSummary: 'The subscription renews automatically.',
      darkPatternsFound: [
        {
          category: 'Automatic Renewal',
          severity: 'MEDIUM',
          explanation: 'The customer must cancel before renewal.',
          evidence: 'The subscription renews every 7 days.'
        }
      ]
    };

    const correctedAnalysis = {
      overallRiskLevel: 'MEDIUM',
      aiSummary: 'The subscription renews automatically.',
      darkPatternsFound: [
        {
          category: 'Automatic Renewal',
          severity: 'MEDIUM',
          explanation: 'The customer must cancel before renewal.',
          evidence: contractText
        }
      ]
    };

    mockGenerateContent
      // First attempt: evidence does not appear in the contract.
      .mockResolvedValueOnce({
        response: {
          text: () => JSON.stringify(invalidAnalysis)
        }
      })
      // Correction attempt: valid supporting quotation.
      .mockResolvedValueOnce({
        response: {
          text: () => JSON.stringify(correctedAnalysis)
        }
      })
      // Final synthesis.
      .mockResolvedValueOnce({
        response: {
          text: () => JSON.stringify(correctedAnalysis)
        }
      });

    const response = await request(app)
      .post('/api/ai/analyze')
      .set('Authorization', `Bearer ${authToken}`)
      .send({ contractText })
      .expect(200);

    expect(response.body.success).toBe(true);
    expect(response.body.analysis).toEqual(correctedAnalysis);
    expect(mockGenerateContent).toHaveBeenCalledTimes(3);

    const savedScans = await ScanResult.find({}).lean();

    expect(savedScans).toHaveLength(1);
    expect(savedScans[0]._id.toString()).toBe(
      response.body.scanId.toString()
    );
    expect(savedScans[0].overallRiskLevel).toBe('MEDIUM');
    expect(savedScans[0].darkPatternsFound[0].evidence).toBe(
      contractText
    );

    // Confirm the correction prompt was actually used.
    const correctionPrompt =
      mockGenerateContent.mock.calls[1][0];

    expect(correctionPrompt).toContain(
      'EVIDENCE CORRECTION REQUIRED'
    );
  });
  test.each([
    ['fabricated', 'The provider may double prices without notice.'],
    ['missing', undefined]
  ])('recovers from %s synthesis evidence', async (_, evidence) => {
    const contractText =
      'The provider may change the subscription price after notice.';

    const validAnalysis = {
      overallRiskLevel: 'MEDIUM',
      aiSummary: 'The provider may change prices.',
      darkPatternsFound: [
        {
          category: 'Price Changes',
          severity: 'MEDIUM',
          explanation: 'Subscription prices may change.',
          evidence: contractText
        }
      ]
    };

    const invalidSynthesis = {
      ...validAnalysis,
      darkPatternsFound: [
        {
          ...validAnalysis.darkPatternsFound[0],
          evidence
        }
      ]
    };

    mockGenerateContent
      // Valid chunk.
      .mockResolvedValueOnce({
        response: {
          text: () => JSON.stringify(validAnalysis)
        }
      })
      // Invalid first synthesis.
      .mockResolvedValueOnce({
        response: {
          text: () => JSON.stringify(invalidSynthesis)
        }
      })
      // Valid corrected synthesis.
      .mockResolvedValueOnce({
        response: {
          text: () => JSON.stringify(validAnalysis)
        }
      });

    const response = await request(app)
      .post('/api/ai/analyze')
      .set('Authorization', `Bearer ${authToken}`)
      .send({ contractText })
      .expect(200);

    expect(response.body.success).toBe(true);
    expect(response.body.analysis).toEqual(validAnalysis);

    // One chunk call, two synthesis calls.
    expect(mockGenerateContent).toHaveBeenCalledTimes(3);

    const correctionPrompt =
      mockGenerateContent.mock.calls[2][0];

    expect(correctionPrompt).toContain(
      'EVIDENCE CORRECTION REQUIRED'
    );

    expect(await ScanResult.countDocuments()).toBe(1);

    const savedScan = await ScanResult.findById(
      response.body.scanId
    ).lean();

    expect(savedScan.darkPatternsFound[0].evidence).toBe(
      contractText
    );
  });

});


test('a high section rating cannot be lowered when its individual findings are medium', async () => {
  const contractText = 'Prices can change. Cancellation requires notice.';
  const section = {
    overallRiskLevel: 'HIGH',
    aiSummary: 'Prices can change and cancellation requires notice.',
    darkPatternsFound: [
      { category: 'Pricing', severity: 'MEDIUM', explanation: 'Prices may rise.', evidence: 'Prices can change.' },
      { category: 'Notice', severity: 'MEDIUM', explanation: 'Advance notice is required.', evidence: 'Cancellation requires notice.' }
    ]
  };
  for (const result of [section, { ...section, overallRiskLevel: 'MEDIUM' }, section]) {
    mockGenerateContent.mockResolvedValueOnce({
      response: { text: () => JSON.stringify(result) }
    });
  }

  const { body } = await request(app)
    .post('/api/ai/analyze')
    .set('Authorization', `Bearer ${authToken}`)
    .send({ contractText })
    .expect(200);

  expect(body.analysis).toEqual(section);
  expect(mockGenerateContent).toHaveBeenCalledTimes(3);
});
