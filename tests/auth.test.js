import { describe, it, expect, afterEach } from 'vitest';
import User from '../models/User.js';
import { useTestDb, api, createUser, nextPhone } from './helpers.js';

const getApp = useTestDb();

const signup = (app, body) => api(app).post('/api/auth/signup').send(body);
const verify = (app, body) => api(app).post('/api/auth/verify-otp').send(body);

describe('phone signup and OTP', () => {
  it('creates a pending registration and applies it only after the OTP is verified', async () => {
    const app = getApp();
    const phoneNumber = nextPhone();
    const res = await signup(app, { phoneNumber, fullName: 'Abebe Kebede', email: 'abebe@example.com', password: 'secret123', role: 'handyman' });
    expect(res.status).toBe(200);
    expect(res.body.otp).toMatch(/^\d{6}$/); // echoed in test/development only

    const before = await User.findOne({ phoneNumber }).select('+password');
    expect(before.isVerified).toBe(false);
    expect(before.password).toBeUndefined();
    expect(before.email).toBeUndefined();
    expect(before.role).toBe('customer');

    const v = await verify(app, { phoneNumber, otp: res.body.otp });
    expect(v.status).toBe(200);
    expect(v.body.token).toBeTruthy();
    expect(v.body.user).toMatchObject({ fullName: 'Abebe Kebede', email: 'abebe@example.com', role: 'handyman', isVerified: true });

    const login = await api(app).post('/api/auth/login').send({ email: 'abebe@example.com', password: 'secret123' });
    expect(login.status).toBe(200);
  });

  it('never stores the OTP in plain text', async () => {
    const app = getApp();
    const phoneNumber = nextPhone();
    const res = await signup(app, { phoneNumber });
    const raw = await User.collection.findOne({ phoneNumber });
    expect(raw.otp.codeHash).toMatch(/^[a-f0-9]{64}$/);
    expect(raw.otp.code).toBeUndefined();
    expect(JSON.stringify(raw)).not.toContain(res.body.otp);
  });

  it('rejects requests to self-assign the admin role', async () => {
    const app = getApp();
    const phoneNumber = nextPhone();
    const res = await signup(app, { phoneNumber, fullName: 'Mallory', role: 'admin' });
    expect(res.status).toBe(400);
    expect(await User.exists({ phoneNumber, role: 'admin' })).toBeNull();
  });

  it('does not let an unauthenticated request change an existing account (takeover regression)', async () => {
    const app = getApp();
    const { user } = await createUser({ email: 'owner@example.com', password: 'ownerpass1', role: 'customer' });

    const res = await signup(app, {
      phoneNumber: user.phoneNumber,
      fullName: 'Attacker',
      email: 'attacker@example.com',
      password: 'attackerpass',
      role: 'handyman',
    });
    expect(res.status).toBe(200);
    expect(res.body.existingAccount).toBe(true);

    const after = await User.findById(user._id).select('+password');
    expect(after.fullName).toBe('Test User');
    expect(after.email).toBe('owner@example.com');
    expect(after.role).toBe('customer');
    expect(await after.comparePassword('ownerpass1')).toBe(true);
    expect(await after.comparePassword('attackerpass')).toBe(false);

    const attackerLogin = await api(app).post('/api/auth/login').send({ email: 'attacker@example.com', password: 'attackerpass' });
    expect(attackerLogin.status).toBe(401);
  });

  it('ignores signup fields sent with verify-otp for an already verified account', async () => {
    const app = getApp();
    const { user } = await createUser({ role: 'customer' });
    const res = await signup(app, { phoneNumber: user.phoneNumber });
    const v = await verify(app, { phoneNumber: user.phoneNumber, otp: res.body.otp, role: 'handyman', fullName: 'Changed' });
    expect(v.status).toBe(200);
    expect(v.body.user.role).toBe('customer');
    expect(v.body.user.fullName).toBe('Test User');
  });

  it('locks the code after too many wrong attempts', async () => {
    const app = getApp();
    const phoneNumber = nextPhone();
    const res = await signup(app, { phoneNumber });
    for (let i = 0; i < 5; i += 1) {
      const bad = await verify(app, { phoneNumber, otp: '000000' === res.body.otp ? '111111' : '000000' });
      expect(bad.status).toBe(400);
    }
    const locked = await verify(app, { phoneNumber, otp: res.body.otp });
    expect(locked.status).toBe(429);
    const afterLock = await verify(app, { phoneNumber, otp: res.body.otp });
    expect(afterLock.status).toBe(400);
  });

  it('rejects expired codes', async () => {
    const app = getApp();
    const phoneNumber = nextPhone();
    const res = await signup(app, { phoneNumber });
    await User.updateOne({ phoneNumber }, { $set: { 'otp.expiresAt': new Date(Date.now() - 1000) } });
    const v = await verify(app, { phoneNumber, otp: res.body.otp });
    expect(v.status).toBe(400);
  });

  describe('resend cooldown', () => {
    afterEach(() => {
      process.env.OTP_RESEND_COOLDOWN_SECONDS = '0';
    });
    it('blocks a second code for the same phone within the cooldown window', async () => {
      process.env.OTP_RESEND_COOLDOWN_SECONDS = '60';
      const app = getApp();
      const phoneNumber = nextPhone();
      expect((await signup(app, { phoneNumber })).status).toBe(200);
      expect((await signup(app, { phoneNumber })).status).toBe(429);
    });
  });

  describe('production without an SMS provider', () => {
    afterEach(() => {
      process.env.NODE_ENV = 'test';
      process.env.JWT_SECRET = 'test-secret-that-is-long-enough-for-hs256-signing';
    });
    it('returns 503 instead of pretending a code was sent, and creates no account', async () => {
      process.env.NODE_ENV = 'production';
      const app = getApp();
      const phoneNumber = nextPhone();
      const res = await signup(app, { phoneNumber, fullName: 'X' });
      expect(res.status).toBe(503);
      expect(res.body.otp).toBeUndefined();
      expect(await User.exists({ phoneNumber })).toBeNull();
    });
  });

  it('rejects malformed phone numbers', async () => {
    const res = await signup(getApp(), { phoneNumber: '0911000000' });
    expect(res.status).toBe(400);
  });
});

describe('password login', () => {
  it('returns the same error for unknown email and wrong password', async () => {
    const app = getApp();
    await createUser({ email: 'known@example.com', password: 'rightpass1' });
    const wrong = await api(app).post('/api/auth/login').send({ email: 'known@example.com', password: 'nope' });
    const unknown = await api(app).post('/api/auth/login').send({ email: 'nobody@example.com', password: 'nope' });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.message).toBe(unknown.body.message);
  });

  it('strips query operators from the request body (NoSQL injection)', async () => {
    const app = getApp();
    await createUser({ email: 'victim@example.com', password: 'victimpass' });
    const res = await api(app).post('/api/auth/login').send({ email: { $ne: null }, password: { $ne: null } });
    expect(res.status).toBe(400);
  });

  it('refuses blocked accounts', async () => {
    const app = getApp();
    await createUser({ email: 'blocked@example.com', password: 'blockedpass', isBlocked: true });
    const res = await api(app).post('/api/auth/login').send({ email: 'blocked@example.com', password: 'blockedpass' });
    expect(res.status).toBe(403);
  });
});

describe('profile', () => {
  it('requires a bearer token', async () => {
    const res = await api(getApp()).get('/api/auth/profile');
    expect(res.status).toBe(401);
  });

  it('cannot be used to change role or verification state', async () => {
    const app = getApp();
    const { auth, user } = await createUser({ isVerified: false });
    const res = await api(app).put('/api/auth/profile').set(auth).send({ fullName: 'New Name', role: 'admin', isVerified: true });
    expect(res.status).toBe(200);
    const after = await User.findById(user._id);
    expect(after.role).toBe('customer');
    expect(after.isVerified).toBe(false);
    expect(after.fullName).toBe('New Name');
  });

  it('rejects non-image profile photos', async () => {
    const { auth } = await createUser();
    const res = await api(getApp()).put('/api/auth/profile').set(auth).send({ profilePhoto: 'data:text/html;base64,PHNjcmlwdD4=' });
    expect(res.status).toBe(400);
  });

  it('requires the current password to change an existing password', async () => {
    const app = getApp();
    const { auth } = await createUser({ email: 'pw@example.com', password: 'original1' });
    const bad = await api(app).put('/api/auth/password').set(auth).send({ currentPassword: 'wrong', newPassword: 'newpassword1' });
    expect(bad.status).toBe(401);
    const ok = await api(app).put('/api/auth/password').set(auth).send({ currentPassword: 'original1', newPassword: 'newpassword1' });
    expect(ok.status).toBe(200);
    const login = await api(app).post('/api/auth/login').send({ email: 'pw@example.com', password: 'newpassword1' });
    expect(login.status).toBe(200);
  });
});
