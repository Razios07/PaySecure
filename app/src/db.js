'use strict';

const { Pool } = require('pg');
const { SecretsManagerClient, GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager');
const logger = require('./logger');

let primaryPool = null;
let replicaPool = null;

const DEFAULT_POOL_CONFIG = {
  max: 20,
  min: 2,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: true } : false,
};

async function getDbCredentials() {
  if (process.env.DB_SECRET_ARN) {
    const client = new SecretsManagerClient({ region: process.env.AWS_REGION || 'us-east-1' });
    const command = new GetSecretValueCommand({ SecretId: process.env.DB_SECRET_ARN });
    const response = await client.send(command);
    return JSON.parse(response.SecretString);
  }

  // Local/test fallback
  return {
    host: process.env.DB_PRIMARY_HOST || 'localhost',
    replica_host: process.env.DB_REPLICA_HOST || process.env.DB_PRIMARY_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT || '5432'),
    dbname: process.env.DB_NAME || 'paysecure',
    username: process.env.DB_USER || 'paysecure_admin',
    password: process.env.DB_PASSWORD || 'changeme',
  };
}

async function initPools() {
  const creds = await getDbCredentials();

  primaryPool = new Pool({
    ...DEFAULT_POOL_CONFIG,
    host: creds.host,
    port: creds.port || 5432,
    database: creds.dbname,
    user: creds.username,
    password: creds.password,
  });

  replicaPool = new Pool({
    ...DEFAULT_POOL_CONFIG,
    host: creds.replica_host || creds.host,
    port: creds.port || 5432,
    database: creds.dbname,
    user: creds.username,
    password: creds.password,
  });

  primaryPool.on('error', (err) => {
    logger.error('Primary pool error', { error: err.message });
  });

  replicaPool.on('error', (err) => {
    logger.error('Replica pool error', { error: err.message });
  });

  // Verify connectivity
  const primaryClient = await primaryPool.connect();
  await primaryClient.query('SELECT 1');
  primaryClient.release();
  logger.info('Primary DB connected');

  const replicaClient = await replicaPool.connect();
  await replicaClient.query('SELECT 1');
  replicaClient.release();
  logger.info('Replica DB connected');

  return { primaryPool, replicaPool };
}

// Write operations: always use primary
function getPrimaryPool() {
  if (!primaryPool) throw new Error('DB pools not initialized');
  return primaryPool;
}

// Read operations: use replica
function getReplicaPool() {
  if (!replicaPool) throw new Error('DB pools not initialized');
  return replicaPool;
}

async function closeAll() {
  if (primaryPool) await primaryPool.end();
  if (replicaPool) await replicaPool.end();
}

module.exports = { initPools, getPrimaryPool, getReplicaPool, closeAll };
