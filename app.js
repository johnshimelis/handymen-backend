import express from 'express';
import mongoose from 'mongoose';
import cors from 'cors';
import helmet from 'helmet';
import passport from './config/passport.js';
import { getConfig } from './config/env.js';
import { sanitizeRequest, apiLimiter } from './middleware/security.js';

import authRoutes from './routes/authRoutes.js';
import handymanRoutes from './routes/handymanRoutes.js';
import jobRoutes from './routes/jobRoutes.js';
import ratingRoutes from './routes/ratingRoutes.js';
import adminRoutes from './routes/adminRoutes.js';
import messageRoutes from './routes/messageRoutes.js';
import notificationRoutes from './routes/notificationRoutes.js';
import contactRoutes from './routes/contactRoutes.js';
import disputeRoutes from './routes/disputeRoutes.js';

const DEFAULT_ORIGINS = ['https://agelgay.com', 'https://www.agelgay.com'];

/**
 * Decide whether a browser origin may call the API with credentials.
 * Production: exact match against FRONTEND_URL, agelgay.com and CORS_ORIGINS.
 * Non-production: additionally any http://localhost:<port> / 127.0.0.1.
 * (The previous check `origin.includes("localhost")` also admitted hosts such
 * as https://localhost.attacker.com.)
 */
export const isAllowedOrigin = (origin, config = getConfig()) => {
  const allowed = new Set([...DEFAULT_ORIGINS, config.frontendUrl, ...config.corsOrigins].filter(Boolean));
  if (allowed.has(origin)) return true;
  if (config.isProduction) return false;
  try {
    const { protocol, hostname } = new URL(origin);
    return protocol === 'http:' && (hostname === 'localhost' || hostname === '127.0.0.1');
  } catch {
    return false;
  }
};

export const createApp = () => {
  const config = getConfig();
  const app = express();

  // Render and most PaaS hosts sit behind one proxy hop; needed for correct client IPs in rate limiting.
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(
    cors({
      origin: (origin, callback) => {
        // Requests with no Origin header (mobile apps, curl, server-to-server) are not CORS requests.
        if (!origin || isAllowedOrigin(origin, config)) return callback(null, true);
        return callback(null, false);
      },
      credentials: true,
    })
  );

  // Profile photos are currently sent as base64 data URLs, hence a larger-than-usual limit.
  app.use(express.json({ limit: config.bodyLimit }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));
  app.use(sanitizeRequest);
  app.use(passport.initialize());

  // Liveness + database readiness. Returns 503 while MongoDB is not connected,
  // so a load balancer / Render health check stops routing traffic here.
  app.get('/api/health', (req, res) => {
    const dbState = mongoose.connection.readyState; // 1 = connected
    const dbOk = dbState === 1;
    res.status(dbOk ? 200 : 503).json({
      success: dbOk,
      message: dbOk ? 'Agelgay API is running' : 'Database not connected',
      database: dbOk ? 'connected' : 'disconnected',
      timestamp: new Date().toISOString(),
    });
  });

  // A small index so opening the API root in a browser explains itself
  // instead of returning "Route not found".
  const apiIndex = (req, res) => {
    res.status(200).json({
      success: true,
      name: 'Agelgay API',
      version: process.env.npm_package_version || '1.0.0',
      health: '/api/health',
      endpoints: [
        '/api/auth',
        '/api/handymen',
        '/api/jobs',
        '/api/ratings',
        '/api/messages',
        '/api/notifications',
        '/api/contact',
        '/api/admin',
      ],
    });
  };
  app.get('/', apiIndex);
  app.get('/api', apiIndex);

  app.use('/api', apiLimiter());
  app.use('/api/auth', authRoutes);
  app.use('/api/handymen', handymanRoutes);
  app.use('/api/jobs', jobRoutes);
  app.use('/api/ratings', ratingRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api/messages', messageRoutes);
  app.use('/api/notifications', notificationRoutes);
  app.use('/api/contact', contactRoutes);
  app.use('/api/disputes', disputeRoutes);

  app.use('*', (req, res) => {
    res.status(404).json({ success: false, message: 'Route not found' });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err.status || err.statusCode || 500;
    if (status >= 500) console.error('Unhandled error:', err);
    res.status(status).json({
      success: false,
      message: status >= 500 && config.isProduction ? 'Internal server error' : err.message || 'Internal server error',
      ...(config.nodeEnv === 'development' && status >= 500 ? { stack: err.stack } : {}),
    });
  });

  return app;
};

export default createApp;
