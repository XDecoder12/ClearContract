import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import app from '../app.js';
import User from '../models/User.js';
import ScanResult from '../models/ScanResult.js';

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

afterEach(async () => {
  await User.deleteMany({});
  await ScanResult.deleteMany({});

  authToken = null;
  userId = null;
});

describe('GET /', () => {
  test('returns the ClearContract API message', async () => {
    const response = await request(app)
      .get('/')
      .expect(200);

    expect(response.text).toBe(
      'ClearContract AI Guardian API is running.'
    );
  });
});

describe('Authentication', () => {
  test('registers a new user', async () => {
    const response = await request(app)
      .post('/api/auth/register')
      .send({
        email: 'test@example.com',
        password: 'TestPassword123!'
      })
      .expect(201);

    expect(response.body.message).toBe(
      'User registered successfully!'
    );

    const user = await User.findOne({
      email: 'test@example.com'
    });

    expect(user).not.toBeNull();
    expect(user.password).not.toBe('TestPassword123!');
  });

  test('rejects duplicate registration', async () => {
    await request(app)
      .post('/api/auth/register')
      .send({
        email: 'duplicate@example.com',
        password: 'TestPassword123!'
      })
      .expect(201);

    const response = await request(app)
      .post('/api/auth/register')
      .send({
        email: 'duplicate@example.com',
        password: 'TestPassword123!'
      })
      .expect(400);

    expect(response.body.error).toBe(
      'User already exists with this email.'
    );
  });

  test('logs in a registered user and returns a token', async () => {
    await request(app)
      .post('/api/auth/register')
      .send({
        email: 'login@example.com',
        password: 'TestPassword123!'
      })
      .expect(201);

    const response = await request(app)
      .post('/api/auth/login')
      .send({
        email: 'login@example.com',
        password: 'TestPassword123!'
      })
      .expect(200);

    expect(response.body.message).toBe('Login successful!');
    expect(typeof response.body.token).toBe('string');
    expect(response.body.token.length).toBeGreaterThan(0);
    expect(response.body.userId).toBeDefined();
  });

  test('rejects invalid login credentials', async () => {
    await request(app)
      .post('/api/auth/register')
      .send({
        email: 'invalid-login@example.com',
        password: 'TestPassword123!'
      })
      .expect(201);

    const response = await request(app)
      .post('/api/auth/login')
      .send({
        email: 'invalid-login@example.com',
        password: 'WrongPassword123!'
      })
      .expect(400);

    expect(response.body.error).toBe(
      'Invalid email or password.'
    );
  });

    test('rejects registration with missing credentials', async () => {
    const response = await request(app)
      .post('/api/auth/register')
      .send({
        email: 'test@example.com'
      })
      .expect(400);

    expect(response.body.error).toBe(
      'Email and password are required.'
    );
  });

  test('rejects registration with an invalid email format', async () => {
    const response = await request(app)
      .post('/api/auth/register')
      .send({
        email: 'not-an-email',
        password: 'TestPassword123!'
      })
      .expect(400);

    expect(response.body.error).toBe(
      'Invalid email format.'
    );
  });

  test('rejects registration with a short password', async () => {
    const response = await request(app)
      .post('/api/auth/register')
      .send({
        email: 'short-password@example.com',
        password: '1234567'
      })
      .expect(400);

    expect(response.body.error).toBe(
      'Password must be at least 8 characters.'
    );
  });

  test('normalizes email addresses during registration', async () => {
    await request(app)
      .post('/api/auth/register')
      .send({
        email: '  Test@Example.COM  ',
        password: 'TestPassword123!'
      })
      .expect(201);

    const user = await User.findOne({
      email: 'test@example.com'
    });

    expect(user).not.toBeNull();
    expect(user.email).toBe('test@example.com');
  });

  test('allows login with normalized email casing', async () => {
    await request(app)
      .post('/api/auth/register')
      .send({
        email: 'normalized@example.com',
        password: 'TestPassword123!'
      })
      .expect(201);

    const response = await request(app)
      .post('/api/auth/login')
      .send({
        email: '  NORMALIZED@EXAMPLE.COM  ',
        password: 'TestPassword123!'
      })
      .expect(200);

    expect(response.body.message).toBe('Login successful!');
    expect(typeof response.body.token).toBe('string');
  });

  test('rejects login with missing credentials', async () => {
    const response = await request(app)
      .post('/api/auth/login')
      .send({
        email: 'login@example.com'
      })
      .expect(400);

    expect(response.body.error).toBe(
      'Email and password are required.'
    );
  });

    test('handles concurrent registration for the same email safely', async () => {
    const registrationPayload = {
      email: 'race-test@example.com',
      password: 'TestPassword123!'
    };

    const [firstResponse, secondResponse] = await Promise.all([
      request(app)
        .post('/api/auth/register')
        .send(registrationPayload),

      request(app)
        .post('/api/auth/register')
        .send(registrationPayload)
    ]);

    const statuses = [
      firstResponse.status,
      secondResponse.status
    ].sort();

    expect(statuses).toEqual([201, 400]);

    const userCount = await User.countDocuments({
      email: 'race-test@example.com'
    });

    expect(userCount).toBe(1);

    const responses = [firstResponse, secondResponse];

    const successfulResponse = responses.find(
      (response) => response.status === 201
    );

    const rejectedResponse = responses.find(
      (response) => response.status === 400
    );

    expect(successfulResponse.body.message).toBe(
      'User registered successfully!'
    );

    expect(rejectedResponse.body.error).toBe(
      'User already exists with this email.'
    );
  });
});

describe('Protected routes', () => {
  test('rejects scan history without authentication', async () => {
    const response = await request(app)
      .get('/api/scans')
      .expect(401);

    expect(response.body.error).toBe(
      'Authentication required.'
    );
  });

  test('rejects AI analysis without authentication', async () => {
    const response = await request(app)
      .post('/api/ai/analyze')
      .send({
        contractText: 'Test contract'
      })
      .expect(401);

    expect(response.body.error).toBe(
      'Authentication required.'
    );
  });
});

describe('Scan history', () => {
  beforeEach(async () => {
    await request(app)
      .post('/api/auth/register')
      .send({
        email: 'history@example.com',
        password: 'TestPassword123!'
      })
      .expect(201);

    const loginResponse = await request(app)
      .post('/api/auth/login')
      .send({
        email: 'history@example.com',
        password: 'TestPassword123!'
      })
      .expect(200);

    authToken = loginResponse.body.token;
    userId = loginResponse.body.userId;
  });

  test('returns an empty history for a new user', async () => {
    const response = await request(app)
      .get('/api/scans')
      .set('Authorization', `Bearer ${authToken}`)
      .expect(200);

    expect(response.body.success).toBe(true);
    expect(response.body.scans).toEqual([]);
  });

  test('paginates tied timestamps by owner even after deleting the cursor row', async () => {
    const scannedAt = new Date();
    const rows = await ScanResult.insertMany(Array.from({ length: 51 }, (_, i) => ({
      userId, scannedAt, aiSummary: String(i)
    })));
    await ScanResult.create({
      userId: new mongoose.Types.ObjectId(),
      scannedAt: new Date(scannedAt.getTime() - 1),
      aiSummary: 'Another owner'
    });
    const read = cursor => request(app)
      .get('/api/scans')
      .query(cursor ? { cursor } : {})
      .set('Authorization', `Bearer ${authToken}`);

    const first = (await read().expect(200)).body;
    expect(first.scans).toHaveLength(50);
    expect(first.nextCursor).toBeTruthy();
    await request(app).delete('/api/scans/' + first.scans.at(-1)._id)
      .set('Authorization', `Bearer ${authToken}`).expect(200);

    const second = (await read(first.nextCursor).expect(200)).body;
    expect(second.scans.map(scan => scan._id)).toEqual([rows[0].id]);
    expect(second.nextCursor).toBeNull();
    expect(new Set([...first.scans, ...second.scans].map(s => s._id)).size).toBe(51);
    await read('invalid').expect(400);
  });

  test('returns only scans belonging to the authenticated user', async () => {
    await ScanResult.collection.insertOne({
      scannedAt: new Date(),
      userId: new mongoose.Types.ObjectId(userId),
      sourceUrl: 'https://example.com/terms?private=123#fragment',
      originalText: 'Example terms',
      darkPatternsFound: [
        {
          category: 'Automatic Renewal',
          explanation: 'The subscription renews automatically.'
        }
      ],
      aiSummary: 'The contract contains an automatic renewal clause.'
    });

    const otherUser = await User.create({
      email: 'other@example.com',
      password: 'hashed-password'
    });

    await ScanResult.create({
      userId: otherUser._id,
      sourceUrl: 'https://other.example.com',
      originalText: 'Other terms',
      darkPatternsFound: [],
      aiSummary: 'Other scan'
    });

    const response = await request(app)
      .get('/api/scans')
      .set('Authorization', `Bearer ${authToken}`)
      .expect(200);

    expect(response.body.success).toBe(true);
    expect(response.body.scans).toHaveLength(1);
    expect(response.body.scans[0].sourceUrl).toBe(
      'https://example.com'
    );

    expect(response.body.scans[0].originalText).toBeUndefined();
  });

test('deletes a scan belonging to the authenticated user', async () => {
  // 1. Create a sample scan in our test database.
  const scan = await ScanResult.create({
    userId,
    sourceUrl: 'https://example.com/terms?private=123#fragment',
    originalText: 'Example contract for deletion',
    darkPatternsFound: [],
    aiSummary: 'Example analysis'
  });

  // 2. Send an authenticated DELETE request.
  const response = await request(app)
    .delete(`/api/scans/${scan._id}`)
    .set('Authorization', `Bearer ${authToken}`)
    .expect(200);

  // 3. Confirm the API reports successful deletion.
  expect(response.body.success).toBe(true);
  expect(response.body.message).toBe(
    'Scan deleted successfully.'
  );

  // 4. Confirm the scan no longer exists in MongoDB.
  const deletedScan = await ScanResult.findById(scan._id);

  expect(deletedScan).toBeNull();
});

test('rejects deletion without authentication', async () => {
  const scan = await ScanResult.create({
    userId,
    originalText: 'Protected scan',
    darkPatternsFound: [],
    aiSummary: 'This scan should remain saved.'
  });

  const response = await request(app)
    .delete(`/api/scans/${scan._id}`)
    .expect(401);

  expect(response.body.error).toBe(
    'Authentication required.'
  );

  const savedScan = await ScanResult.findById(scan._id);

  expect(savedScan).not.toBeNull();
});

test('rejects an invalid scan ID', async () => {
  const response = await request(app)
    .delete('/api/scans/invalid-id')
    .set('Authorization', `Bearer ${authToken}`)
    .expect(400);

  expect(response.body.error).toBe('Invalid scan ID.');
});

test('returns 404 when the scan does not exist', async () => {
  const nonexistentId = new mongoose.Types.ObjectId();

  const response = await request(app)
    .delete(`/api/scans/${nonexistentId}`)
    .set('Authorization', `Bearer ${authToken}`)
    .expect(404);

  expect(response.body.error).toBe('Scan not found.');
});

test('prevents deleting another user’s scan', async () => {
  const otherUser = await User.create({
    email: 'another-user@example.com',
    password: 'hashed-password'
  });

  const otherScan = await ScanResult.create({
    userId: otherUser._id,
    originalText: 'Another user contract',
    darkPatternsFound: [],
    aiSummary: 'Private analysis belonging to another user.'
  });

  const response = await request(app)
    .delete(`/api/scans/${otherScan._id}`)
    .set('Authorization', `Bearer ${authToken}`)
    .expect(404);

  expect(response.body.error).toBe('Scan not found.');

  // Confirm the other user's document was NOT deleted.
  const savedScan = await ScanResult.findById(otherScan._id);

  expect(savedScan).not.toBeNull();
});

});

describe('POST /api/ai/analyze validation', () => {
  beforeEach(async () => {
    await request(app)
      .post('/api/auth/register')
      .send({
        email: 'ai-validation@example.com',
        password: 'TestPassword123!'
      })
      .expect(201);

    const loginResponse = await request(app)
      .post('/api/auth/login')
      .send({
        email: 'ai-validation@example.com',
        password: 'TestPassword123!'
      })
      .expect(200);

    authToken = loginResponse.body.token;
  });

  test('rejects a non-string contract', async () => {
    const response = await request(app)
      .post('/api/ai/analyze')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        contractText: 12345
      })
      .expect(400);

    expect(response.body.error).toBe(
      'Contract text must be a string.'
    );
  });

  test('rejects an empty contract', async () => {
    const response = await request(app)
      .post('/api/ai/analyze')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        contractText: '   '
      })
      .expect(400);

    expect(response.body.error).toBe(
      'Contract text cannot be empty.'
    );
  });

  test('rejects an oversized contract', async () => {
    const oversizedText = 'A'.repeat(200001);

    const response = await request(app)
      .post('/api/ai/analyze')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        contractText: oversizedText
      })
      .expect(413);

    expect(response.body.error).toContain(
      '200,000 character limit'
    );
  });

  test('rejects an invalid source URL', async () => {
    const response = await request(app)
      .post('/api/ai/analyze')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        contractText: 'This is a valid contract.',
        sourceUrl: 'javascript:alert(1)'
      })
      .expect(400);

    expect(response.body.error).toBe(
      'Invalid source URL.'
    );
  });
});