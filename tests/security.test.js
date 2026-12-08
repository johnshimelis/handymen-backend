import { describe, it, expect } from 'vitest';
import { isAllowedOrigin } from '../app.js';
import { resolveRedirectBase } from '../controllers/googleAuthController.js';
import { splitCommission, parseAmount } from '../utils/money.js';
import { canTransition, allowedNextStatuses } from '../services/jobStateMachine.js';
import { getConfig, validateConfig } from '../config/env.js';
import { useTestDb, api } from './helpers.js';

const getApp = useTestDb();

const prodConfig = { ...getConfig(), isProduction: true, frontendUrl: 'https://agelgay.com', corsOrigins: [], mobileAllowedRedirects: [] };
const devConfig = { ...getConfig(), isProduction: false, frontendUrl: undefined, corsOrigins: [], mobileAllowedRedirects: [] };

describe('CORS origin policy', () => {
  it('rejects look-alike hosts that the old substring check accepted', () => {
    expect(isAllowedOrigin('https://localhost.attacker.example', devConfig)).toBe(false);
    expect(isAllowedOrigin('https://evil-localhost.com', devConfig)).toBe(false);
    expect(isAllowedOrigin('http://localhost:8080', prodConfig)).toBe(false);
  });
  it('accepts configured and local development origins', () => {
    expect(isAllowedOrigin('https://agelgay.com', prodConfig)).toBe(true);
    expect(isAllowedOrigin('http://localhost:5173', devConfig)).toBe(true);
  });
  it('does not emit CORS headers for disallowed origins', async () => {
    const res = await api(getApp()).get('/api/health').set('Origin', 'https://evil.example');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('OAuth redirect', () => {
  it('only redirects to exact allowed origins or the app deep link', () => {
    expect(resolveRedirectBase('https://agelgay.com', prodConfig)).toBe('https://agelgay.com');
    expect(resolveRedirectBase('agelgay://auth', prodConfig)).toBe('agelgay://auth');
    expect(resolveRedirectBase('https://agelgay.com.attacker.example', prodConfig)).toBe('https://agelgay.com');
    expect(resolveRedirectBase('https://agelgay.com@attacker.example', prodConfig)).toBe('https://agelgay.com');
    expect(resolveRedirectBase('agelgay://auth.evil', prodConfig)).toBe('https://agelgay.com');
  });
});

describe('HTTP hardening', () => {
  it('sets security headers and hides the framework', async () => {
    const res = await api(getApp()).get('/api/health');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });
  it('returns JSON 404s', async () => {
    const res = await api(getApp()).get('/api/nope');
    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
  });
});

describe('money', () => {
  it('splits commission exactly in cents', () => {
    expect(splitCommission(333.33, 10)).toEqual({ amount: 333.33, commission: 33.33, providerEarning: 300 });
    expect(splitCommission(0.1 + 0.2, 10)).toEqual({ amount: 0.3, commission: 0.03, providerEarning: 0.27 });
    expect(splitCommission(1999.99, 12.5)).toEqual({ amount: 1999.99, commission: 250, providerEarning: 1749.99 });
  });
  it('parses amounts strictly', () => {
    expect(parseAmount('100.50')).toBe(100.5);
    expect(parseAmount(10.555)).toBeNull();
    expect(parseAmount(-1)).toBeNull();
    expect(parseAmount('1e3')).toBe(1000);
    expect(parseAmount(NaN)).toBeNull();
  });
});

describe('job state machine', () => {
  it('encodes who may move a job where', () => {
    expect(canTransition('requested', 'accepted', 'provider')).toBe(true);
    expect(canTransition('requested', 'accepted', 'customer')).toBe(false);
    expect(canTransition('completed', 'in_progress', 'provider')).toBe(false);
    expect(canTransition('in_progress', 'cancelled', 'provider')).toBe(false);
    expect(allowedNextStatuses('accepted', 'provider').sort()).toEqual(['cancelled', 'in_progress', 'on_the_way']);
  });
});

describe('configuration validation', () => {
  it('requires a strong JWT secret in production', () => {
    expect(validateConfig({ ...prodConfig, mongoUri: 'x', jwtSecret: 'short', commissionRatePercent: 10 })).toContain(
      'JWT_SECRET must be at least 32 characters in production'
    );
    expect(validateConfig({ ...devConfig, mongoUri: 'x', jwtSecret: 'short', commissionRatePercent: 10 })).toEqual([]);
  });
});

describe('API index and health', () => {
  it('GET /api describes the API instead of 404', async () => {
    const res = await api(getApp()).get('/api');
    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Agelgay API');
    expect(res.body.health).toBe('/api/health');
  });

  it('GET /api/health reports the database connection', async () => {
    const res = await api(getApp()).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.database).toBe('connected');
  });
});
