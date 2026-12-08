import rateLimit from 'express-rate-limit';
import { getConfig } from '../config/env.js';

/**
 * Remove MongoDB operator keys (`$gt`, `$ne`, ...) and dotted keys from
 * user-supplied objects so request data can never be interpreted as a query
 * operator (NoSQL injection). Mutates in place.
 */
const stripOperators = (value, depth = 0) => {
  if (depth > 20 || value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    value.forEach((v) => stripOperators(v, depth + 1));
    return;
  }
  for (const key of Object.keys(value)) {
    if (key.startsWith('$') || key.includes('.') || key === '__proto__' || key === 'constructor' || key === 'prototype') {
      delete value[key];
    } else {
      stripOperators(value[key], depth + 1);
    }
  }
};

export const sanitizeRequest = (req, _res, next) => {
  stripOperators(req.body);
  stripOperators(req.params);
  // req.query is a getter in newer Express versions; mutate the parsed object in place.
  if (req.query && typeof req.query === 'object') stripOperators(req.query);
  next();
};

const limiterHandler = (req, res) => {
  res.status(429).json({
    success: false,
    message: 'Too many requests. Please wait a moment and try again.',
  });
};

const makeLimiter = ({ windowMs, limit }) => {
  const config = getConfig();
  if (!config.rateLimit.enabled) {
    return (_req, _res, next) => next();
  }
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: limiterHandler,
  });
};

/** Global API limiter: generous, protects against floods. */
export const apiLimiter = () => makeLimiter({ windowMs: 60 * 1000, limit: 300 });

/** Strict limiter for credential and OTP endpoints. */
export const authLimiter = () => makeLimiter({ windowMs: 15 * 60 * 1000, limit: 30 });

/** Public contact form: a handful of messages per client per hour. */
export const contactLimiter = () => makeLimiter({ windowMs: 60 * 60 * 1000, limit: 10 });
