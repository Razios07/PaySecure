'use strict';

const express = require('express');
const { v4: uuidv4 } = require('uuid');
const Joi = require('joi');
const { getPrimaryPool, getReplicaPool } = require('./db');
const logger = require('./logger');
const metrics = require('./metrics');

const router = express.Router();

const paymentSchema = Joi.object({
  amount: Joi.number().positive().precision(2).max(1000000).required(),
  currency: Joi.string().valid('USD', 'EUR', 'GBP', 'INR').default('USD'),
  merchant_id: Joi.string().alphanum().max(64).required(),
  customer_id: Joi.string().alphanum().max(64).required(),
  description: Joi.string().max(255).optional(),
  idempotency_key: Joi.string().uuid().optional(),
});

// POST /payments - create a new payment (writes to PRIMARY)
router.post('/', async (req, res) => {
  const { error, value } = paymentSchema.validate(req.body);
  if (error) {
    return res.status(400).json({ error: 'Validation failed', details: error.details[0].message });
  }

  const end = metrics.transactionDuration.startTimer({ type: 'payment' });
  metrics.activePayments.inc();
  const txId = value.idempotency_key || uuidv4();

  try {
    const pool = getPrimaryPool();
    const dbEnd = metrics.dbQueryDuration.startTimer({ operation: 'insert', target: 'primary' });

    // Idempotency check
    const existing = await pool.query(
      'SELECT id, status, amount, currency FROM transactions WHERE idempotency_key = $1',
      [txId]
    );

    if (existing.rows.length > 0) {
      dbEnd();
      const t = existing.rows[0];
      logger.info('Idempotent payment request', { txId, existing_id: t.id });
      return res.status(200).json({ id: t.id, status: t.status, amount: t.amount, currency: t.currency, idempotent: true });
    }

    const result = await pool.query(
      `INSERT INTO transactions (id, idempotency_key, amount, currency, merchant_id, customer_id, description, status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'processing', NOW(), NOW())
       RETURNING id, status, amount, currency, created_at`,
      [uuidv4(), txId, value.amount, value.currency, value.merchant_id, value.customer_id, value.description || null]
    );
    dbEnd();

    const tx = result.rows[0];

    // Simulate payment processing
    const processResult = await processPayment(tx.id, value.amount, pool);

    metrics.transactionCounter.inc({ status: processResult.status, type: 'payment', currency: value.currency });
    metrics.transactionAmount.observe({ currency: value.currency }, value.amount);

    logger.info('Payment processed', {
      txId: tx.id,
      status: processResult.status,
      amount: value.amount,
      currency: value.currency,
      merchant_id: value.merchant_id,
    });

    end({ status: processResult.status });
    res.status(201).json({ id: tx.id, status: processResult.status, amount: value.amount, currency: value.currency });
  } catch (err) {
    end({ status: 'error' });
    metrics.transactionCounter.inc({ status: 'error', type: 'payment', currency: value.currency || 'USD' });
    logger.error('Payment creation failed', { error: err.message, stack: err.stack });
    res.status(500).json({ error: 'Payment processing failed' });
  } finally {
    metrics.activePayments.dec();
  }
});

// GET /payments/:id - fetch single transaction (reads from REPLICA)
router.get('/:id', async (req, res) => {
  const { id } = req.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return res.status(400).json({ error: 'Invalid transaction ID format' });
  }

  const dbEnd = metrics.dbQueryDuration.startTimer({ operation: 'select', target: 'replica' });
  try {
    const pool = getReplicaPool();
    const result = await pool.query(
      'SELECT id, status, amount, currency, merchant_id, customer_id, description, created_at, updated_at FROM transactions WHERE id = $1',
      [id]
    );
    dbEnd();

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Transaction not found' });
    }

    res.json(result.rows[0]);
  } catch (err) {
    dbEnd();
    logger.error('Transaction fetch failed', { error: err.message, id });
    res.status(500).json({ error: 'Failed to fetch transaction' });
  }
});

// GET /payments - list transactions (reads from REPLICA)
router.get('/', async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page || '1'));
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || '20')));
  const offset = (page - 1) * limit;
  const status = req.query.status;
  const merchant_id = req.query.merchant_id;

  const dbEnd = metrics.dbQueryDuration.startTimer({ operation: 'select_list', target: 'replica' });
  try {
    const pool = getReplicaPool();
    const conditions = [];
    const params = [];

    if (status) { conditions.push(`status = $${params.length + 1}`); params.push(status); }
    if (merchant_id) { conditions.push(`merchant_id = $${params.length + 1}`); params.push(merchant_id); }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    params.push(limit, offset);

    const result = await pool.query(
      `SELECT id, status, amount, currency, merchant_id, customer_id, description, created_at, updated_at
       FROM transactions ${where}
       ORDER BY created_at DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );
    dbEnd();

    const countParams = conditions.length > 0 ? params.slice(0, -2) : [];
    const countResult = await pool.query(
      `SELECT COUNT(*) FROM transactions ${where}`,
      countParams
    );

    res.json({
      data: result.rows,
      pagination: {
        page,
        limit,
        total: parseInt(countResult.rows[0].count),
        pages: Math.ceil(parseInt(countResult.rows[0].count) / limit),
      },
    });
  } catch (err) {
    dbEnd();
    logger.error('Transaction list failed', { error: err.message });
    res.status(500).json({ error: 'Failed to list transactions' });
  }
});

// POST /payments/:id/refund - refund (writes to PRIMARY)
router.post('/:id/refund', async (req, res) => {
  const { id } = req.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return res.status(400).json({ error: 'Invalid transaction ID format' });
  }

  const end = metrics.transactionDuration.startTimer({ type: 'refund' });
  try {
    const pool = getPrimaryPool();
    const tx = await pool.query(
      'SELECT id, status, amount, currency FROM transactions WHERE id = $1 FOR UPDATE',
      [id]
    );

    if (tx.rows.length === 0) return res.status(404).json({ error: 'Transaction not found' });
    if (tx.rows[0].status !== 'completed') {
      return res.status(400).json({ error: `Cannot refund transaction with status: ${tx.rows[0].status}` });
    }

    await pool.query(
      `UPDATE transactions SET status = 'refunded', updated_at = NOW() WHERE id = $1`,
      [id]
    );

    metrics.transactionCounter.inc({ status: 'refunded', type: 'refund', currency: tx.rows[0].currency });
    end({ status: 'refunded' });
    logger.info('Payment refunded', { txId: id });

    res.json({ id, status: 'refunded', refunded_at: new Date().toISOString() });
  } catch (err) {
    end({ status: 'error' });
    logger.error('Refund failed', { error: err.message, id });
    res.status(500).json({ error: 'Refund failed' });
  }
});

async function processPayment(txId, amount, pool) {
  // Simulate processing latency (50-200ms)
  await new Promise((r) => setTimeout(r, 50 + Math.random() * 150));

  // 98.5% success rate simulation
  const success = Math.random() > 0.015;
  const status = success ? 'completed' : 'failed';
  const failReason = success ? null : 'insufficient_funds';

  await pool.query(
    `UPDATE transactions SET status = $1, fail_reason = $2, updated_at = NOW() WHERE id = $3`,
    [status, failReason, txId]
  );

  return { status };
}

module.exports = router;
