'use strict';

const request = require('supertest');

// Mock db module
jest.mock('../src/db', () => {
  const mockQuery = jest.fn();
  const mockPool = {
    query: mockQuery,
    totalCount: 5,
    idleCount: 3,
    waitingCount: 0,
  };
  return {
    initPools: jest.fn().mockResolvedValue({ primaryPool: mockPool, replicaPool: mockPool }),
    getPrimaryPool: jest.fn().mockReturnValue(mockPool),
    getReplicaPool: jest.fn().mockReturnValue(mockPool),
    closeAll: jest.fn().mockResolvedValue(),
    _mockQuery: mockQuery,
  };
});

const db = require('../src/db');
const mockQuery = db._mockQuery;

let app;

beforeAll(async () => {
  mockQuery.mockResolvedValue({ rows: [{ '?column?': 1 }] });
  // Set env before requiring server
  process.env.NODE_ENV = 'test';
  process.env.PORT = '0';
  app = require('../src/server');
  await new Promise((r) => setTimeout(r, 200));
});

beforeEach(() => {
  mockQuery.mockReset();
});

describe('GET /healthz', () => {
  it('returns 200 ok', async () => {
    const res = await request(app).get('/healthz');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });
});

describe('GET /readyz', () => {
  it('returns 200 when DB is reachable', async () => {
    mockQuery.mockResolvedValue({ rows: [{ '?column?': 1 }] });
    const res = await request(app).get('/readyz');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ready');
  });

  it('returns 503 when DB fails', async () => {
    mockQuery.mockRejectedValue(new Error('Connection refused'));
    const res = await request(app).get('/readyz');
    expect(res.status).toBe(503);
  });
});

describe('POST /api/v1/payments', () => {
  const validPayload = {
    amount: 100.50,
    currency: 'USD',
    merchant_id: 'merchant123',
    customer_id: 'customer456',
  };

  it('creates payment successfully', async () => {
    // idempotency check returns empty
    mockQuery
      .mockResolvedValueOnce({ rows: [] })
      // insert returns new row
      .mockResolvedValueOnce({ rows: [{ id: 'abc-123', status: 'processing', amount: '100.50', currency: 'USD', created_at: new Date() }] })
      // update to completed
      .mockResolvedValueOnce({ rows: [] });

    const res = await request(app).post('/api/v1/payments').send(validPayload);
    expect(res.status).toBe(201);
    expect(res.body).toHaveProperty('id');
    expect(res.body).toHaveProperty('status');
  });

  it('rejects invalid payload', async () => {
    const res = await request(app).post('/api/v1/payments').send({ amount: -10 });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Validation failed');
  });

  it('returns idempotent response for duplicate key', async () => {
    mockQuery.mockResolvedValueOnce({
      rows: [{ id: 'existing-id', status: 'completed', amount: '100.50', currency: 'USD' }],
    });

    const res = await request(app)
      .post('/api/v1/payments')
      .send({ ...validPayload, idempotency_key: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11' });
    expect(res.status).toBe(200);
    expect(res.body.idempotent).toBe(true);
  });
});

describe('GET /api/v1/payments/:id', () => {
  it('returns transaction from replica', async () => {
    const tx = { id: 'abc-123', status: 'completed', amount: '100.50', currency: 'USD', merchant_id: 'm1', customer_id: 'c1', description: null, created_at: new Date(), updated_at: new Date() };
    mockQuery.mockResolvedValueOnce({ rows: [tx] });

    const res = await request(app).get('/api/v1/payments/a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11');
    expect(res.status).toBe(200);
    expect(res.body.id).toBe('abc-123');
  });

  it('returns 404 for unknown id', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    const res = await request(app).get('/api/v1/payments/a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11');
    expect(res.status).toBe(404);
  });

  it('returns 400 for invalid id format', async () => {
    const res = await request(app).get('/api/v1/payments/not-a-uuid');
    expect(res.status).toBe(400);
  });
});

describe('GET /metrics', () => {
  it('returns prometheus metrics', async () => {
    const res = await request(app).get('/metrics');
    expect(res.status).toBe(200);
    expect(res.text).toContain('paysecure_');
  });
});
