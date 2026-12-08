import { describe, it, expect } from 'vitest';
import AuditLog from '../models/AuditLog.js';
import Handyman from '../models/Handyman.js';
import User from '../models/User.js';
import Notification from '../models/Notification.js';
import { useTestDb, api, createUser, createProvider, createAdmin } from './helpers.js';

const getApp = useTestDb();

const decide = (app, admin, handymanId, body) =>
  api(app).put(`/api/admin/handymen/${handymanId}/verification`).set(admin.auth).send(body);

describe('admin access control', () => {
  it('rejects non-admins on every admin route', async () => {
    const app = getApp();
    const customer = await createUser();
    const provider = await createProvider();
    for (const u of [customer, provider]) {
      expect((await api(app).get('/api/admin/dashboard/stats').set(u.auth)).status).toBe(403);
      expect((await api(app).get('/api/admin/users').set(u.auth)).status).toBe(403);
    }
    expect((await api(app).get('/api/admin/users')).status).toBe(401);
  });

  it('enforces per-role permissions server-side', async () => {
    const app = getApp();
    const support = await createAdmin('CUSTOMER_SUPPORT');
    const provider = await createProvider();
    expect((await api(app).get('/api/admin/users').set(support.auth)).status).toBe(200);
    expect((await decide(app, support, provider.handyman._id, { status: 'APPROVED' })).status).toBe(403);
    expect((await api(app).put(`/api/admin/users/${provider.user._id}/block`).set(support.auth).send({ isBlocked: true, reason: 'spam account' })).status).toBe(403);
    expect((await api(app).get('/api/admin/payments').set(support.auth)).status).toBe(403);

    const me = await api(app).get('/api/admin/me').set(support.auth);
    expect(me.body.admin.adminRole).toBe('CUSTOMER_SUPPORT');
    expect(me.body.admin.permissions).not.toContain('providers.verify');
  });

  it('treats legacy admins without adminRole as SUPER_ADMIN', async () => {
    const admin = await createAdmin();
    const me = await api(getApp()).get('/api/admin/me').set(admin.auth);
    expect(me.body.admin.adminRole).toBe('SUPER_ADMIN');
  });
});

describe('provider verification workflow', () => {
  it('runs SUBMITTED -> UNDER_REVIEW -> ADDITIONAL_INFO -> resubmit -> APPROVED with audit and notifications', async () => {
    const app = getApp();
    const reviewer = await createAdmin('PROVIDER_VERIFICATION_ADMIN');
    const provider = await createProvider({}, { verificationStatus: 'SUBMITTED' });
    const id = provider.handyman._id;

    expect((await decide(app, reviewer, id, { status: 'UNDER_REVIEW' })).status).toBe(200);

    const noReason = await decide(app, reviewer, id, { status: 'ADDITIONAL_INFORMATION_REQUIRED' });
    expect(noReason.status).toBe(400);

    const info = await decide(app, reviewer, id, {
      status: 'ADDITIONAL_INFORMATION_REQUIRED',
      reason: 'Missing trade certificate',
      note: 'Please add your trade certificate number to your description.',
    });
    expect(info.status).toBe(200);

    const mine = await api(app).get('/api/handymen/profile/me').set(provider.auth);
    expect(mine.body.handyman.verificationStatus).toBe('ADDITIONAL_INFORMATION_REQUIRED');
    expect(mine.body.handyman.verificationNote).toMatch(/trade certificate/);

    expect((await api(app).post('/api/handymen/profile/me/submit-verification').set(provider.auth)).status).toBe(200);
    const approve = await decide(app, reviewer, id, { status: 'APPROVED' });
    expect(approve.status).toBe(200);

    const h = await Handyman.findById(id);
    expect(h.verificationStatus).toBe('APPROVED');
    expect(h.isVerified).toBe(true);

    const actions = (await AuditLog.find({ targetId: id }).sort({ createdAt: 1 })).map((a) => a.action);
    expect(actions).toEqual([
      'provider.verification.under_review',
      'provider.verification.additional_information_required',
      'provider.verification.approved',
    ]);
    expect(await Notification.countDocuments({ recipient: provider.user._id })).toBe(3);
  });

  it('refuses invalid transitions and requires reasons for rejection', async () => {
    const app = getApp();
    const admin = await createAdmin();
    const provider = await createProvider({}, { verificationStatus: 'SUBMITTED' });
    expect((await decide(app, admin, provider.handyman._id, { status: 'SUSPENDED', reason: 'abusive behaviour' })).status).toBe(409);
    expect((await decide(app, admin, provider.handyman._id, { status: 'REJECTED' })).status).toBe(400);
    expect((await decide(app, admin, provider.handyman._id, { status: 'REJECTED', reason: 'Identity could not be confirmed' })).status).toBe(200);
    // provider cannot resubmit while approved/suspended, but can after rejection
    expect((await api(app).post('/api/handymen/profile/me/submit-verification').set(provider.auth)).status).toBe(200);
  });

  it('maps the legacy verify endpoint onto the workflow', async () => {
    const app = getApp();
    const admin = await createAdmin();
    const provider = await createProvider(); // legacy doc: no verificationStatus, isVerified false
    const on = await api(app).put(`/api/admin/handymen/${provider.handyman._id}/verify`).set(admin.auth).send({ isVerified: true });
    expect(on.status).toBe(200);
    expect((await Handyman.findById(provider.handyman._id)).verificationStatus).toBe('APPROVED');
    const off = await api(app).put(`/api/admin/handymen/${provider.handyman._id}/verify`).set(admin.auth).send({ isVerified: false });
    expect(off.status).toBe(200);
    const h = await Handyman.findById(provider.handyman._id);
    expect(h.verificationStatus).toBe('SUSPENDED');
    expect(h.isVerified).toBe(false);
  });

  it('lists the review queue including legacy unverified profiles', async () => {
    const app = getApp();
    const admin = await createAdmin();
    await createProvider(); // legacy, unverified
    await createProvider({}, { verificationStatus: 'SUBMITTED' });
    await createProvider({}, { verificationStatus: 'APPROVED', isVerified: true });
    const res = await api(app).get('/api/admin/handymen?status=SUBMITTED').set(admin.auth);
    expect(res.body.total).toBe(2);
    expect(res.body.handymen[0].allowedDecisions).toContain('APPROVED');
  });
});

describe('account suspension', () => {
  it('requires a reason, blocks login, hides the provider and is audited', async () => {
    const app = getApp();
    const admin = await createAdmin('OPERATIONS_ADMIN');
    const provider = await createProvider({ email: 'p@example.com', password: 'providerpw' });

    expect((await api(app).put(`/api/admin/users/${provider.user._id}/block`).set(admin.auth).send({ isBlocked: true })).status).toBe(400);
    const res = await api(app).put(`/api/admin/users/${provider.user._id}/block`).set(admin.auth).send({ isBlocked: true, reason: 'Repeated no-shows' });
    expect(res.status).toBe(200);

    expect((await api(app).get('/api/auth/profile').set(provider.auth)).status).toBe(403);
    expect((await api(app).post('/api/auth/login').send({ email: 'p@example.com', password: 'providerpw' })).status).toBe(403);
    const search = await api(app).get('/api/handymen/search?locationName=Bole');
    expect(search.body.count).toBe(0);

    const log = await AuditLog.findOne({ targetId: provider.user._id });
    expect(log).toMatchObject({ action: 'user.block', reason: 'Repeated no-shows' });

    await api(app).put(`/api/admin/users/${provider.user._id}/block`).set(admin.auth).send({ isBlocked: false });
    expect((await api(app).get('/api/handymen/search?locationName=Bole')).body.count).toBe(1);
  });

  it('prevents self-blocking and non-super admins blocking admins', async () => {
    const app = getApp();
    const ops = await createAdmin('OPERATIONS_ADMIN');
    const other = await createAdmin('ANALYST');
    expect((await api(app).put(`/api/admin/users/${ops.user._id}/block`).set(ops.auth).send({ isBlocked: true, reason: 'testing self' })).status).toBe(400);
    expect((await api(app).put(`/api/admin/users/${other.user._id}/block`).set(ops.auth).send({ isBlocked: true, reason: 'not allowed' })).status).toBe(403);
  });
});

describe('admin data endpoints', () => {
  it('computes dashboard stats from real data', async () => {
    const app = getApp();
    const admin = await createAdmin();
    await createUser();
    await createProvider({}, { verificationStatus: 'SUBMITTED' });
    const res = await api(app).get('/api/admin/dashboard/stats').set(admin.auth);
    expect(res.status).toBe(200);
    expect(res.body.stats.users).toMatchObject({ total: 3, customers: 1, handymen: 1 });
    expect(res.body.stats.handymen.pendingVerification).toBe(1);
    expect(res.body.stats.jobs.last14Days).toHaveLength(14);
    expect(res.body.stats.jobs.last14Days.at(-1).date).toBe(new Date().toISOString().slice(0, 10));
    expect(res.body.stats.support).toEqual({ open: 0 });
    expect(res.body.stats.revenue.totalCommission).toBe(0);
  });

  it('searches users and caps page size', async () => {
    const app = getApp();
    const admin = await createAdmin();
    await createUser({ fullName: 'Selam Tadesse' });
    const res = await api(app).get('/api/admin/users?q=selam&limit=5000').set(admin.auth);
    expect(res.body.total).toBe(1);
    const all = await api(app).get('/api/admin/users?limit=5000').set(admin.auth);
    expect(all.body.pages).toBe(1);
  });

  it('never returns password hashes or OTP state', async () => {
    const app = getApp();
    const admin = await createAdmin();
    await createUser({ email: 'x@example.com', password: 'secretpw1' });
    const res = await api(app).get('/api/admin/users').set(admin.auth);
    const body = JSON.stringify(res.body);
    expect(body).not.toContain('password');
    expect(body).not.toContain('codeHash');
  });

  it('lets only super admins change admin roles, with an audit entry', async () => {
    const app = getApp();
    const sup = await createAdmin('SUPER_ADMIN');
    const target = await createAdmin('ANALYST');
    const res = await api(app).put(`/api/admin/users/${target.user._id}/admin-role`).set(sup.auth).send({ adminRole: 'FINANCE_ADMIN', reason: 'Moved to finance' });
    expect(res.status).toBe(200);
    expect((await User.findById(target.user._id)).adminRole).toBe('FINANCE_ADMIN');
    expect(await AuditLog.countDocuments({ action: 'admin.role.change' })).toBe(1);
    expect((await api(app).put(`/api/admin/users/${sup.user._id}/admin-role`).set(target.auth).send({ adminRole: 'ANALYST', reason: 'revenge' })).status).toBe(403);
  });
});

describe('audit log immutability', () => {
  it('blocks updates and deletes through the model', async () => {
    const admin = await createAdmin();
    const entry = await AuditLog.create({ actor: admin.user._id, actorRole: 'SUPER_ADMIN', action: 'x', targetType: 'User', targetId: admin.user._id });
    await expect(AuditLog.updateOne({ _id: entry._id }, { reason: 'tamper' })).rejects.toThrow(/immutable/);
    await expect(AuditLog.deleteOne({ _id: entry._id })).rejects.toThrow(/immutable/);
    entry.reason = 'tamper';
    await expect(entry.save()).rejects.toThrow(/immutable/);
  });
});
