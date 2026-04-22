'use strict';

const winston = require('winston');

const transports = [
  new winston.transports.Console({
    format: winston.format.combine(
      winston.format.timestamp(),
      winston.format.json()
    ),
  }),
];

if (process.env.LOKI_HOST) {
  const LokiTransport = require('winston-loki');
  transports.push(
    new LokiTransport({
      host: process.env.LOKI_HOST,
      labels: {
        app: 'paysecure-api',
        env: process.env.NODE_ENV || 'development',
      },
      json: true,
      format: winston.format.json(),
    })
  );
}

const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    winston.format.json()
  ),
  defaultMeta: {
    service: 'paysecure-api',
    version: process.env.APP_VERSION || '1.0.0',
  },
  transports,
});

module.exports = logger;
