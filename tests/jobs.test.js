import { describe, it, expect } from 'vitest';
import Payment from '../models/Payment.js';
import Handyman from '../models/Handyman.js';
import Notification from '../models/Notification.js';
import { useTestDb, api, createUser, createProvider, createAdmin, jobPayload } from './helpers.js';

const getApp = useTestDb();

const setup = async () => {
  const app = getApp();
  const customer = await createUser();
  const provider = await createProvider();
  const created = await api(app).post('/api/jobs').set(customer.auth).send(jobPayload(provider.handyman._id));
  expect(created.status).toBe(201);
  return { app, customer, provider, jobId: created.body.job._id };
};

const status = (app, provider, jobId, s) => api(app).put(`/api/jobs/${jobId}/status`).set(provider.auth).send({ status: s });

describe('job creation', () => {
  it('records the request, notifies the provider and starts the status history', async () => {
    const { app, provider, jobId, customer } = await setup();
    const job = (await api(app).get(`/api/jobs/${jobId}`).set(customer.auth)).body.job;
    expect(job.status).toBe('requested');
    expect(job.statusHistory).toHaveLength(1);
    expect(job.commission).toBe(50);
    expect(await Notification.countDocuments({ recipient: provider.user._id })).toBe(1);
  });

  it('accepts the provider user id as well as the profile id', async () => {
    const app = getApp();
    const customer = await createUser();
    const provider = await createProvider();
    const res = await api(app).post('/api/jobs').set(customer.auth).send(jobPayload(provider.user._id));
    expect(res.status).toBe(201);
  });

  it('rejects invalid prices and coordinates', async () => {
    const app = getApp();
    const customer = await createUser();
    const provider = await createProvider();
    for (const price of [0, -5, 'abc', 10.555]) {
      const res = await api(app).post('/api/jobs').set(customer.auth).send(jobPayload(provider.handyman._id, { price }));
      expect(res.status).toBe(400);
    }
    const badLoc = await api(app)
      .post('/api/jobs')
      .set(customer.auth)
      .send(jobPayload(provider.handyman._id, { location: { coordinates: [500, 8], address: 'x' } }));
    expect(badLoc.status).toBe(400);
  });

  it('does not let a provider book themselves', async () => {
    const app = getApp();
    const provider = await createProvider();
    const res = await api(app).post('/api/jobs').set(provider.auth).send(jobPayload(provider.handyman._id));
    expect(res.status).toBe(400);
  });
});

describe('job lifecycle (state machine)', () => {
  it('runs the full happy path and creates exactly one payment record with exact commission', async () => {
    const app = getApp();
    const customer = await createUser();
    const provider = await createProvider();
    const created = await api(app).post('/api/jobs').set(customer.auth).send(jobPayload(provider.handyman._id, { price: 333.33 }));
    const jobId = created.body.job._id;

    expect((await api(app).put(`/api/jobs/${jobId}/accept`).set(provider.auth).send({})).status).toBe(200);
    expect((await status(app, provider, jobId, 'on_the_way')).status).toBe(200);
    expect((await status(app, provider, jobId, 'in_progress')).status).toBe(200);
    expect((await status(app, provider, jobId, 'completed')).status).toBe(200);

    const payments = await Payment.find({ jobId });
    expect(payments).toHaveLength(1);
    expect(payments[0].amount).toBe(333.33);
    expect(payments[0].commission).toBe(33.33);
    expect(payments[0].handymanEarning).toBe(300);
    expect(payments[0].status).toBe('pending');

    const h = await Handyman.findById(provider.handyman._id);
    expect(h.totalJobs).toBe(1);
    expect(h.completedJobs).toBe(1);

    const job = (await api(app).get(`/api/jobs/${jobId}`).set(customer.auth)).body;
    expect(job.job.statusHistory.map((s) => s.to)).toEqual(['requested', 'accepted', 'on_the_way', 'in_progress', 'completed']);
    expect(job.canConfirmCompletion).toBe(true);
  });

  it('allows accepted -> in_progress directly (used by the mobile app)', async () => {
    const { app, provider, jobId } = await setup();
    await api(app).put(`/api/jobs/${jobId}/accept`).set(provider.auth).send({});
    expect((await status(app, provider, jobId, 'in_progress')).status).toBe(200);
  });

  it('blocks moving a completed job back to in_progress (duplicate payment regression)', async () => {
    const { app, provider, jobId } = await setup();
    await api(app).put(`/api/jobs/${jobId}/accept`).set(provider.auth).send({});
    await status(app, provider, jobId, 'in_progress');
    await status(app, provider, jobId, 'completed');

    expect((await status(app, provider, jobId, 'in_progress')).status).toBe(409);
    expect((await status(app, provider, jobId, 'completed')).status).toBe(409);
    expect(await Payment.countDocuments({ jobId })).toBe(1);
  });

  it('blocks skipping acceptance', async () => {
    const { app, provider, jobId } = await setup();
    expect((await status(app, provider, jobId, 'on_the_way')).status).toBe(409);
    expect((await status(app, provider, jobId, 'completed')).status).toBe(409);
  });

  it('moves a declined request to "rejected" (previously stayed "requested")', async () => {
    const { app, provider, jobId, customer } = await setup();
    const res = await api(app).put(`/api/jobs/${jobId}/reject`).set(provider.auth).send({ reason: 'Fully booked' });
    expect(res.status).toBe(200);
    expect(res.body.job.status).toBe('rejected');
    expect(res.body.job.rejectionReason).toBe('Fully booked');
    expect((await api(app).put(`/api/jobs/${jobId}/accept`).set(provider.auth).send({})).status).toBe(409);
    expect((await api(app).put(`/api/jobs/${jobId}/cancel`).set(customer.auth).send({})).status).toBe(404);
  });

  it('only lets one of two concurrent accepts win', async () => {
    const { app, provider, jobId } = await setup();
    const [a, b] = await Promise.all([
      api(app).put(`/api/jobs/${jobId}/accept`).set(provider.auth).send({}),
      api(app).put(`/api/jobs/${jobId}/accept`).set(provider.auth).send({}),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect((await Handyman.findById(provider.handyman._id)).totalJobs).toBe(1);
  });

  it('lets the customer cancel only before work starts', async () => {
    const { app, provider, jobId, customer } = await setup();
    await api(app).put(`/api/jobs/${jobId}/accept`).set(provider.auth).send({});
    await status(app, provider, jobId, 'in_progress');
    const res = await api(app).put(`/api/jobs/${jobId}/cancel`).set(customer.auth).send({ reason: 'changed mind' });
    expect(res.status).toBe(404);
  });

  it('records customer cancellation with reason and actor', async () => {
    const { app, jobId, customer } = await setup();
    const res = await api(app).put(`/api/jobs/${jobId}/cancel`).set(customer.auth).send({ reason: 'Found someone else' });
    expect(res.status).toBe(200);
    expect(res.body.job).toMatchObject({ status: 'cancelled', cancelledBy: 'customer', cancellationReason: 'Found someone else' });
  });
});

describe('job authorization', () => {
  it('hides a job from unrelated users but shows it to admins', async () => {
    const { app, jobId } = await setup();
    const stranger = await createUser();
    expect((await api(app).get(`/api/jobs/${jobId}`).set(stranger.auth)).status).toBe(403);
    const admin = await createAdmin();
    expect((await api(app).get(`/api/jobs/${jobId}`).set(admin.auth)).status).toBe(200);
  });

  it("does not let a provider act on another provider's job", async () => {
    const { app, jobId } = await setup();
    const other = await createProvider();
    expect((await api(app).put(`/api/jobs/${jobId}/accept`).set(other.auth).send({})).status).toBe(404);
    expect((await status(app, other, jobId, 'on_the_way')).status).toBe(404);
  });

  it('does not let a customer accept a job', async () => {
    const { app, jobId, customer } = await setup();
    expect((await api(app).put(`/api/jobs/${jobId}/accept`).set(customer.auth).send({})).status).toBe(403);
  });

  it('returns 404 rather than 500 for malformed ids', async () => {
    const { app, customer } = await setup();
    expect((await api(app).get('/api/jobs/not-an-id').set(customer.auth)).status).toBe(404);
  });
});

describe('customer inspection', () => {
  const completeJob = async () => {
    const ctx = await setup();
    await api(ctx.app).put(`/api/jobs/${ctx.jobId}/accept`).set(ctx.provider.auth).send({});
    await status(ctx.app, ctx.provider, ctx.jobId, 'in_progress');
    await status(ctx.app, ctx.provider, ctx.jobId, 'completed');
    return ctx;
  };

  it('lets the customer confirm completion exactly once', async () => {
    const { app, jobId, customer } = await completeJob();
    const ok = await api(app).put(`/api/jobs/${jobId}/confirm-completion`).set(customer.auth).send({});
    expect(ok.status).toBe(200);
    expect(ok.body.job.customerConfirmedAt).toBeTruthy();
    expect((await api(app).put(`/api/jobs/${jobId}/confirm-completion`).set(customer.auth).send({})).status).toBe(409);
    expect((await api(app).put(`/api/jobs/${jobId}/report-issue`).set(customer.auth).send({ description: 'The tap still drips a lot' })).status).toBe(409);
  });

  it('lets the customer report a problem and surfaces it to admins', async () => {
    const { app, jobId, customer } = await completeJob();
    const res = await api(app).put(`/api/jobs/${jobId}/report-issue`).set(customer.auth).send({ description: 'The tap still drips a lot' });
    expect(res.status).toBe(200);
    const admin = await createAdmin();
    const list = await api(app).get('/api/admin/jobs?issues=true').set(admin.auth);
    expect(list.body.total).toBe(1);
  });

  it('refuses inspection before completion and by other users', async () => {
    const { app, jobId, customer } = await setup();
    expect((await api(app).put(`/api/jobs/${jobId}/confirm-completion`).set(customer.auth).send({})).status).toBe(409);
    const stranger = await createUser();
    expect((await api(app).put(`/api/jobs/${jobId}/confirm-completion`).set(stranger.auth).send({})).status).toBe(404);
  });
});

describe('ratings', () => {
  it('allows one whole-star rating per completed job and updates the provider average', async () => {
    const { app, provider, jobId, customer } = await setup();
    expect((await api(app).post(`/api/ratings/job/${jobId}`).set(customer.auth).send({ rating: 5 })).status).toBe(400);
    await api(app).put(`/api/jobs/${jobId}/accept`).set(provider.auth).send({});
    await status(app, provider, jobId, 'in_progress');
    await status(app, provider, jobId, 'completed');
    expect((await api(app).post(`/api/ratings/job/${jobId}`).set(customer.auth).send({ rating: 4.5 })).status).toBe(400);
    expect((await api(app).post(`/api/ratings/job/${jobId}`).set(customer.auth).send({ rating: 4, comment: 'Good' })).status).toBe(201);
    expect((await api(app).post(`/api/ratings/job/${jobId}`).set(customer.auth).send({ rating: 5 })).status).toBe(400);
    const h = await Handyman.findById(provider.handyman._id);
    expect(h.rating.average).toBe(4);
    expect(h.rating.count).toBe(1);
  });
});
