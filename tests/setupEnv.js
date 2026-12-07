process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-that-is-long-enough-for-hs256-signing';
process.env.RATE_LIMIT_ENABLED = 'false';
process.env.OTP_RESEND_COOLDOWN_SECONDS = '0';
process.env.COMMISSION_RATE = '10';
delete process.env.SMS_PROVIDER;
delete process.env.GOOGLE_CLIENT_ID;
delete process.env.GOOGLE_CLIENT_SECRET;
