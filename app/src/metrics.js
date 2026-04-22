'use strict';

const promClient = require('prom-client');

// Enable default metrics (CPU, memory, event loop, etc.)
promClient.collectDefaultMetrics({
  prefix: 'paysecure_',
  gcDurationBuckets: [0.001, 0.01, 0.1, 1, 2, 5],
});

// Payment transaction counter
const transactionCounter = new promClient.Counter({
  name: 'paysecure_transactions_total',
  help: 'Total number of payment transactions',
  labelNames: ['status', 'type', 'currency'],
});

// Transaction duration histogram
const transactionDuration = new promClient.Histogram({
  name: 'paysecure_transaction_duration_seconds',
  help: 'Payment transaction processing duration',
  labelNames: ['type', 'status'],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
});

// Transaction amount histogram
const transactionAmount = new promClient.Histogram({
  name: 'paysecure_transaction_amount_usd',
  help: 'Payment transaction amounts in USD',
  labelNames: ['currency'],
  buckets: [1, 10, 50, 100, 500, 1000, 5000, 10000],
});

// HTTP request duration
const httpRequestDuration = new promClient.Histogram({
  name: 'paysecure_http_request_duration_seconds',
  help: 'HTTP request duration',
  labelNames: ['method', 'route', 'status_code'],
  buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 5],
});

// DB query duration
const dbQueryDuration = new promClient.Histogram({
  name: 'paysecure_db_query_duration_seconds',
  help: 'Database query duration',
  labelNames: ['operation', 'target'],
  buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1],
});

// DB connection pool gauges
const dbPoolSize = new promClient.Gauge({
  name: 'paysecure_db_pool_size',
  help: 'Database connection pool size',
  labelNames: ['role'],
});

const dbPoolIdle = new promClient.Gauge({
  name: 'paysecure_db_pool_idle',
  help: 'Idle database connections',
  labelNames: ['role'],
});

const dbPoolWaiting = new promClient.Gauge({
  name: 'paysecure_db_pool_waiting',
  help: 'Waiting database connection requests',
  labelNames: ['role'],
});

// Active payments gauge
const activePayments = new promClient.Gauge({
  name: 'paysecure_active_payments',
  help: 'Currently processing payments',
});

function httpMetricsMiddleware(req, res, next) {
  const end = httpRequestDuration.startTimer();
  res.on('finish', () => {
    const route = req.route ? req.path : req.path.replace(/\/[0-9a-f-]{36}/gi, '/:id');
    end({ method: req.method, route, status_code: res.statusCode });
  });
  next();
}

function updatePoolMetrics(primaryPool, replicaPool) {
  if (primaryPool) {
    dbPoolSize.set({ role: 'primary' }, primaryPool.totalCount);
    dbPoolIdle.set({ role: 'primary' }, primaryPool.idleCount);
    dbPoolWaiting.set({ role: 'primary' }, primaryPool.waitingCount);
  }
  if (replicaPool) {
    dbPoolSize.set({ role: 'replica' }, replicaPool.totalCount);
    dbPoolIdle.set({ role: 'replica' }, replicaPool.idleCount);
    dbPoolWaiting.set({ role: 'replica' }, replicaPool.waitingCount);
  }
}

module.exports = {
  registry: promClient.register,
  transactionCounter,
  transactionDuration,
  transactionAmount,
  httpRequestDuration,
  dbQueryDuration,
  dbPoolSize,
  dbPoolIdle,
  dbPoolWaiting,
  activePayments,
  httpMetricsMiddleware,
  updatePoolMetrics,
};
