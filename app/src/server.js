'use strict';

const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const compression = require('compression');
const rateLimit = require('express-rate-limit');
const { initPools, getPrimaryPool, getReplicaPool, closeAll } = require('./db');
const logger = require('./logger');
const metrics = require('./metrics');
const paymentsRouter = require('./routes/payments');

const app = express();
const PORT = process.env.PORT || 3000;

// Security middleware
app.use(helmet({
  hsts: { maxAge: 31536000, includeSubDomains: true, preload: true },
  contentSecurityPolicy: true,
  noSniff: true,
}));

app.use(cors({
  origin: process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(',') : false,
  methods: ['GET', 'POST'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Idempotency-Key'],
}));

app.use(compression());
app.use(express.json({ limit: '10kb' }));

// Rate limiting
const limiter = rateLimit({
  windowMs: 60 * 1000,
  max: parseInt(process.env.RATE_LIMIT || '200'),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later' },
});
app.use('/api/', limiter);

// Metrics middleware
app.use(metrics.httpMetricsMiddleware);

// Request logging
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    logger.info('HTTP request', {
      method: req.method,
      path: req.path,
      status: res.statusCode,
      duration_ms: Date.now() - start,
      ip: req.ip,
    });
  });
  next();
});

// Health endpoints
app.get('/healthz', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

app.get('/readyz', async (req, res) => {
  try {
    await getPrimaryPool().query('SELECT 1');
    await getReplicaPool().query('SELECT 1');
    res.json({ status: 'ready', db_primary: 'ok', db_replica: 'ok' });
  } catch (err) {
    logger.error('Readiness check failed', { error: err.message });
    res.status(503).json({ status: 'not ready', error: err.message });
  }
});

// Prometheus metrics endpoint
app.get('/metrics', async (req, res) => {
  try {
    res.set('Content-Type', metrics.registry.contentType);
    const primaryPool = getPrimaryPool();
    const replicaPool = getReplicaPool();
    metrics.updatePoolMetrics(primaryPool, replicaPool);
    res.end(await metrics.registry.metrics());
  } catch (err) {
    res.status(500).end(err.message);
  }
});

// API routes
app.use('/api/v1/payments', paymentsRouter);

// 404 handler
app.use((req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// Error handler
app.use((err, req, res, next) => {
  logger.error('Unhandled error', { error: err.message, stack: err.stack });
  res.status(500).json({ error: 'Internal server error' });
});

let server;

async function start() {
  try {
    await initPools();

    const primaryPool = getPrimaryPool();

    // Initialize schema
    await primaryPool.query(`
      CREATE TABLE IF NOT EXISTS transactions (
        id UUID PRIMARY KEY,
        idempotency_key UUID UNIQUE NOT NULL,
        amount NUMERIC(15,2) NOT NULL,
        currency VARCHAR(3) NOT NULL DEFAULT 'USD',
        merchant_id VARCHAR(64) NOT NULL,
        customer_id VARCHAR(64) NOT NULL,
        description TEXT,
        status VARCHAR(20) NOT NULL DEFAULT 'processing',
        fail_reason VARCHAR(100),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_transactions_merchant ON transactions(merchant_id);
      CREATE INDEX IF NOT EXISTS idx_transactions_customer ON transactions(customer_id);
      CREATE INDEX IF NOT EXISTS idx_transactions_status ON transactions(status);
      CREATE INDEX IF NOT EXISTS idx_transactions_created ON transactions(created_at DESC);
    `);

    logger.info('Schema initialized');

    server = app.listen(PORT, () => {
      logger.info(`PaySecure API listening on port ${PORT}`);
    });

    // Pool metrics refresh every 15s
    setInterval(() => {
      metrics.updatePoolMetrics(getPrimaryPool(), getReplicaPool());
    }, 15000);

  } catch (err) {
    logger.error('Startup failed', { error: err.message });
    process.exit(1);
  }
}

process.on('SIGTERM', async () => {
  logger.info('SIGTERM received, shutting down gracefully');
  server?.close(async () => {
    await closeAll();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 30000);
});

process.on('SIGINT', async () => {
  logger.info('SIGINT received');
  server?.close(async () => {
    await closeAll();
    process.exit(0);
  });
});

start();

module.exports = app;
