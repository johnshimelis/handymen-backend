import { describe, it, expect } from 'vitest';
import User from '../models/User.js';
import { useTestDb, api, createUser, createProvider, createAdmin } from './helpers.js';

const getApp = useTestDb();

const registration = {
  skillCategories: ['Electrical'],
  experience: 4,
  serviceDescription: 'Wiring, sockets and lighting',
  basePrice: 400,
  priceType: 'per_hour',
  location: { coordinates: [38.79, 8.99], areaName: 'Bole' },
};

describe('provider onboarding', () => {
  it('puts a new profile in the review queue without verifying it', async () => {
    const app = getApp();
    const customer = await createUser();
    const res = await api(app).post('/api/handymen/register').set(customer.auth).send(registration);
    expect(res.status).toBe(201);
    expect(res.body.handyman).toMatchObject({ isVerified: false, verificationStatus: 'SUBMITTED' });
    expect((await User.findById(customer.user._id)).role).toBe('handyman');
  });

  it('cannot self-verify through profile updates', async () => {
    const app = getApp();
    const provider = await createProvider();
    await api(app).put('/api/handymen/profile/me').set(provider.auth).send({ isVerified: true, verificationStatus: 'APPROVED' });
    const me = await api(app).get('/api/handymen/profile/me').set(provider.auth);
    expect(me.body.handyman.isVerified).toBe(false);
    expect(me.body.handyman.verificationStatus).not.toBe('APPROVED');
  });

  it('does not let an admin account turn itself into a provider', async () => {
    const admin = await createAdmin();
    const res = await api(getApp()).post('/api/handymen/register').set(admin.auth).send(registration);
    expect(res.status).toBe(403);
    expect((await User.findById(admin.user._id)).role).toBe('admin');
  });

  it('validates registration input', async () => {
    const app = getApp();
    const customer = await createUser();
    const bad = await api(app).post('/api/handymen/register').set(customer.auth).send({ ...registration, basePrice: -1 });
    expect(bad.status).toBe(400);
    const badLoc = await api(app).post('/api/handymen/register').set(customer.auth).send({ ...registration, location: { coordinates: ['a', 'b'], areaName: 'x' } });
    expect(badLoc.status).toBe(400);
  });
});

describe('public search', () => {
  it('finds providers by area and category and supports the verified filter', async () => {
    const app = getApp();
    await createProvider({}, { verificationStatus: 'APPROVED', isVerified: true });
    await createProvider({}, { verificationStatus: 'SUBMITTED' });
    const all = await api(app).get('/api/handymen/search?locationName=Bole&category=plumb');
    expect(all.body.count).toBe(2);
    const verified = await api(app).get('/api/handymen/search?locationName=Bole&verified=true');
    expect(verified.body.count).toBe(1);
  });

  it('hides suspended providers', async () => {
    const app = getApp();
    await createProvider({}, { verificationStatus: 'SUSPENDED' });
    const res = await api(app).get('/api/handymen/search?locationName=Bole');
    expect(res.body.count).toBe(0);
  });

  it('searches by coordinates within a radius', async () => {
    const app = getApp();
    await createProvider();
    const near = await api(app).get('/api/handymen/search?latitude=8.98&longitude=38.76&maxDistance=5');
    expect(near.body.count).toBe(1);
    const bad = await api(app).get('/api/handymen/search?latitude=999&longitude=38.76');
    expect(bad.status).toBe(400);
  });

  it('returns 404 for unknown or malformed provider ids and hides verification notes', async () => {
    const app = getApp();
    const p = await createProvider({}, { verificationNote: 'internal-ish note' });
    expect((await api(app).get('/api/handymen/not-an-id')).status).toBe(404);
    const res = await api(app).get(`/api/handymen/${p.handyman._id}`);
    expect(res.status).toBe(200);
    expect(res.body.handyman.verificationNote).toBeUndefined();
  });
});
