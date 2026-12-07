import mongoose from 'mongoose';
import { getConfig } from '../config/env.js';

/**
 * Respond with a 500 without leaking internal error details in production.
 * The full error is always logged server-side.
 */
export const serverError = (res, error, message = 'Internal server error', context = '') => {
  console.error(`${context ? `${context}: ` : ''}${message}`, error);
  const { isProduction } = getConfig();
  return res.status(500).json({
    success: false,
    message,
    ...(!isProduction && error?.message ? { error: error.message } : {}),
  });
};

export const badRequest = (res, message, extra = {}) =>
  res.status(400).json({ success: false, message, ...extra });

export const notFound = (res, message = 'Not found') =>
  res.status(404).json({ success: false, message });

export const forbidden = (res, message = 'Access denied') =>
  res.status(403).json({ success: false, message });

export const isValidObjectId = (id) =>
  typeof id === 'string' && mongoose.Types.ObjectId.isValid(id) && String(new mongoose.Types.ObjectId(id)) === id;

/** Parse ?page=&limit= with sane bounds so clients cannot request unbounded pages. */
export const parsePagination = (query, { defaultLimit = 20, maxLimit = 100 } = {}) => {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(maxLimit, Math.max(1, parseInt(query.limit, 10) || defaultLimit));
  return { page, limit, skip: (page - 1) * limit };
};

export const escapeRegex = (str) => String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
