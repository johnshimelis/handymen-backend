/**
 * Centralised runtime configuration.
 *
 * Every environment variable the backend reads should be resolved here so the
 * rules (defaults, required-in-production, minimum strength) live in one place.
 * Variable names are unchanged from the original deployment so existing Render
 * configuration keeps working.
 */

const toInt = (value, fallback) => {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
};

const toList = (value) =>
  String(value || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

export const getConfig = () => {
  const nodeEnv = process.env.NODE_ENV || 'development';
  return {
    nodeEnv,
    isProduction: nodeEnv === 'production',
    isTest: nodeEnv === 'test',
    port: toInt(process.env.PORT, 5000),
    mongoUri: process.env.MONGODB_URI,
    jwtSecret: process.env.JWT_SECRET,
    jwtExpire: process.env.JWT_EXPIRE || '7d',
    commissionRatePercent: Number(process.env.COMMISSION_RATE ?? 10),
    frontendUrl: process.env.FRONTEND_URL,
    // Extra allowed browser origins (comma separated), e.g. a staging site.
    corsOrigins: toList(process.env.CORS_ORIGINS),
    mobileAllowedRedirects: toList(process.env.MOBILE_APP_ALLOWED_REDIRECTS),
    otp: {
      ttlMinutes: toInt(process.env.OTP_EXPIRE_MINUTES, 10),
      maxAttempts: toInt(process.env.OTP_MAX_ATTEMPTS, 5),
      resendCooldownSeconds: toInt(process.env.OTP_RESEND_COOLDOWN_SECONDS, 60),
      // Existing behaviour: the OTP is echoed in the HTTP response in development.
      // This must never be enabled for a real launch (see SECURITY_AUDIT).
      echoInResponse: nodeEnv === 'development' || nodeEnv === 'test',
    },
    sms: {
      provider: process.env.SMS_PROVIDER || (nodeEnv === 'production' ? 'none' : 'console'),
    },
    rateLimit: {
      enabled: process.env.RATE_LIMIT_ENABLED !== 'false',
    },
    bodyLimit: process.env.JSON_BODY_LIMIT || '8mb',
  };
};

/**
 * Fail fast on configuration that would make the service insecure or broken.
 * Returns a list of problems; callers decide whether to exit.
 */
export const validateConfig = (config = getConfig()) => {
  const problems = [];
  if (!config.mongoUri) problems.push('MONGODB_URI is required');
  if (!config.jwtSecret) problems.push('JWT_SECRET is required');
  if (config.isProduction && config.jwtSecret && config.jwtSecret.length < 32) {
    problems.push('JWT_SECRET must be at least 32 characters in production');
  }
  if (!Number.isFinite(config.commissionRatePercent) || config.commissionRatePercent < 0 || config.commissionRatePercent > 100) {
    problems.push('COMMISSION_RATE must be a number between 0 and 100');
  }
  return problems;
};
