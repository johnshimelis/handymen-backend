// Load environment variables FIRST, before any other imports read process.env
import 'dotenv/config';

import mongoose from 'mongoose';
import connectDB from './config/database.js';
import { getConfig, validateConfig } from './config/env.js';
import { createApp } from './app.js';

const config = getConfig();
const problems = validateConfig(config);
if (problems.length > 0) {
  console.error('❌ Invalid configuration:\n - ' + problems.join('\n - '));
  process.exit(1);
}

await connectDB();

const app = createApp();
const server = app.listen(config.port, () => {
  console.log(`🚀 Agelgay API listening on port ${config.port} (${config.nodeEnv})`);
  if (config.otp.echoInResponse) {
    console.warn('⚠️  OTP codes are echoed in API responses (NODE_ENV=development). Never use this for a real launch.');
  }
  if (config.sms.provider === 'none') {
    console.warn('⚠️  No SMS provider configured: phone OTP login will return 503 until SMS_PROVIDER is set.');
  }
});

// Graceful shutdown: platforms (Render, Docker, Kubernetes) send SIGTERM on
// deploys. Stop accepting connections, let in-flight requests finish, then
// close the database connection.
let shuttingDown = false;
const shutdown = (signal) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received: shutting down…`);
  const force = setTimeout(() => process.exit(1), 10000);
  force.unref();
  server.close(async () => {
    try {
      await mongoose.connection.close();
    } finally {
      process.exit(0);
    }
  });
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
