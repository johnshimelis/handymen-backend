import { describe, it, expect } from 'vitest';
import Dispute from '../models/Dispute.js';
import Job from '../models/Job.js';
import Notification from '../models/Notification.js';
import AuditLog from '../models/AuditLog.js';
import { useTestDb, api, createUser, createProvider, createAdmin, jobPayload } from './helpers.js';

const getApp = useTestDb();

/** A job moved to `upTo` by the provider. */
const jobAt = async (upTo = 'completed') => {
  const app = getApp();
  const customer = await createUser({ fullName: 'Sara Customer' });
  const provider = await createProvider({ fullName: 'Abel Plumber' });
  const created = await api(app).post('/api/jobs').set(customer.auth).send(jobPayload(provider.handyman._id));
  const jobId = created.body.job._id;
  const steps = ['accepted', 'on_the_way', 'in_progress', 'completed'];
  for (const s of steps.slice(0, steps.indexOf(upTo) + 1)) {
    const res = s === 'accepted'
      ? await api(app).put(`/api/jobs/${jobId}/accept`).set(provider.auth).send({})
      : await api(app).put(`/api/jobs/${jobId}/status`).set(provider.auth).send({ status: s });
    expect(res.status).toBe(200);
  }
  return { app, customer, provider, jobId };
};

const report = (app, who, jobId, extra = {}) =>
  api(app).post('/api/disputes').set(who.auth).send({ jobId, category: 'quality', description: 'The tap still leaks after the repair.', requestedOutcome: 'rework', ...extra });

describe('opening a dispute', () => {
  it('lets the customer report a problem on finished work, blocks confirmation and tells the provider', async () => {
    const { app, customer, provider, jobId } = await jobAt('completed');
    const res = await report(app, customer, jobId);
    expect(res.status).toBe(201);
    expect(res.body.dispute.status).toBe('open');
    expect(res.body.dispute.openedByRole).toBe('customer');
    expect(res.body.dispute.reference).toMatch(/^DSP-/);

    const job = await Job.findById(jobId);
    expect(job.customerIssueReport.reportedAt).toBeTruthy();
    expect((await api(app).put(`/api/jobs/${jobId}/confirm-completion`).set(customer.auth)).status).toBe(409);

    const notes = await Notification.find({ recipient: provider.user._id, title: 'A problem was reported' });
    expect(notes).toHaveLength(1);
    expect(String(notes[0].data.disputeId)).toBe(res.body.dispute._id);
    expect(String(notes[0].data.jobId)).toBe(jobId);
  });

  it('lets the customer confirm again once the report is withdrawn', async () => {
    const { app, customer, jobId } = await jobAt('completed');
    const res = await report(app, customer, jobId);
    let detail = await api(app).get(`/api/jobs/${jobId}`).set(customer.auth);
    expect(detail.body.canConfirmCompletion).toBe(false);

    expect((await api(app).post(`/api/disputes/${res.body.dispute._id}/withdraw`).set(customer.auth).send({ reason: 'Fixed it together' })).status).toBe(200);
    detail = await api(app).get(`/api/jobs/${jobId}`).set(customer.auth);
    expect(detail.body.canConfirmCompletion).toBe(true);
    expect((await api(app).put(`/api/jobs/${jobId}/confirm-completion`).set(customer.auth)).status).toBe(200);
  });

  it('a legacy issue report with no dispute still blocks confirmation', async () => {
    const { app, customer, jobId } = await jobAt('completed');
    await Job.updateOne({ _id: jobId }, { customerIssueReport: { reportedAt: new Date(), description: 'Old style report from before disputes.' } });
    expect((await api(app).put(`/api/jobs/${jobId}/confirm-completion`).set(customer.auth)).status).toBe(409);
  });

  it('the older report-issue endpoint also opens a dispute', async () => {
    const { app, customer, jobId } = await jobAt('completed');
    const res = await api(app).put(`/api/jobs/${jobId}/report-issue`).set(customer.auth).send({ description: 'Water is still dripping under the sink.' });
    expect(res.status).toBe(200);
    expect(res.body.disputeId).toBeTruthy();
    const d = await Dispute.findById(res.body.disputeId);
    expect(d.category).toBe('quality');
    expect(d.active).toBe(true);
  });

  it('lets the provider report a customer no-show while the job is under way', async () => {
    const { app, provider, jobId } = await jobAt('on_the_way');
    const res = await report(app, provider, jobId, { category: 'no_show', description: 'Nobody was home at the agreed time.' });
    expect(res.status).toBe(201);
    expect(res.body.dispute.openedByRole).toBe('provider');
  });

  it('allows only one active dispute per job', async () => {
    const { app, customer, provider, jobId } = await jobAt('completed');
    expect((await report(app, customer, jobId)).status).toBe(201);
    const second = await report(app, provider, jobId, { category: 'pricing', description: 'Customer has not paid the agreed amount.' });
    expect(second.status).toBe(409);
    expect(await Dispute.countDocuments({ job: jobId })).toBe(1);
  });

  it('refuses requests that have not been accepted yet', async () => {
    const app = getApp();
    const customer = await createUser();
    const provider = await createProvider();
    const created = await api(app).post('/api/jobs').set(customer.auth).send(jobPayload(provider.handyman._id));
    expect((await report(app, customer, created.body.job._id)).status).toBe(409);
  });

  it('refuses reports after the window has passed', async () => {
    const { app, customer, jobId } = await jobAt('completed');
    await Job.updateOne({ _id: jobId }, { completedAt: new Date(Date.now() - 40 * 86_400_000) });
    const res = await report(app, customer, jobId);
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/within 30 days/);
  });

  it('validates category and description, and hides jobs from strangers', async () => {
    const { app, customer, jobId } = await jobAt('completed');
    expect((await report(app, customer, jobId, { category: 'refund_me' })).status).toBe(400);
    expect((await report(app, customer, jobId, { description: 'bad' })).status).toBe(400);
    const stranger = await createUser();
    expect((await report(app, stranger, jobId)).status).toBe(404);
  });
});

describe('dispute conversation', () => {
  it('lets both parties reply, records the first response and hides internal notes', async () => {
    const { app, customer, provider, jobId } = await jobAt('completed');
    const id = (await report(app, customer, jobId)).body.dispute._id;

    const reply = await api(app).post(`/api/disputes/${id}/comments`).set(provider.auth).send({ text: 'I can come back tomorrow at 10.' });
    expect(reply.status).toBe(201);
    expect(reply.body.dispute.otherPartyRespondedAt).toBeTruthy();

    const support = await createAdmin('CUSTOMER_SUPPORT');
    expect((await api(app).post(`/api/disputes/${id}/comments`).set(support.auth).send({ text: 'Provider has a good record.', internal: true })).status).toBe(201);

    const asCustomer = await api(app).get(`/api/disputes/job/${jobId}`).set(customer.auth);
    expect(asCustomer.status).toBe(200);
    expect(asCustomer.body.dispute.timeline.map((e) => e.text)).not.toContain('Provider has a good record.');
    expect(asCustomer.body.dispute.assignedTo).toBeUndefined();

    const asAdmin = await api(app).get(`/api/disputes/${id}`).set(support.auth);
    expect(asAdmin.body.dispute.timeline.map((e) => e.text)).toContain('Provider has a good record.');
  });

  it('keeps strangers and read-only admins out', async () => {
    const { app, customer, jobId } = await jobAt('completed');
    const id = (await report(app, customer, jobId)).body.dispute._id;
    const stranger = await createUser();
    expect((await api(app).get(`/api/disputes/${id}`).set(stranger.auth)).status).toBe(404);
    expect((await api(app).get(`/api/disputes/job/${jobId}`).set(stranger.auth)).status).toBe(404);
    expect((await api(app).post(`/api/disputes/${id}/comments`).set(stranger.auth).send({ text: 'hello there' })).status).toBe(404);
    const content = await createAdmin('CONTENT_ADMIN');
    expect((await api(app).get(`/api/disputes/${id}`).set(content.auth)).status).toBe(404);
    expect((await api(app).get('/api/admin/disputes').set(content.auth)).status).toBe(403);
  });

  it('only the opener can withdraw', async () => {
    const { app, customer, provider, jobId } = await jobAt('completed');
    const id = (await report(app, customer, jobId)).body.dispute._id;
    expect((await api(app).post(`/api/disputes/${id}/withdraw`).set(provider.auth).send({})).status).toBe(403);
    const res = await api(app).post(`/api/disputes/${id}/withdraw`).set(customer.auth).send({ reason: 'We sorted it out.' });
    expect(res.status).toBe(200);
    expect(res.body.dispute.status).toBe('withdrawn');
    // A new report is possible once the previous one is closed.
    expect((await report(app, provider, jobId, { category: 'pricing', description: 'The agreed price was not paid.' })).status).toBe(201);
  });
});

describe('admin handling', () => {
  it('support assigns, resolves with a reason, audits and notifies both parties', async () => {
    const { app, customer, provider, jobId } = await jobAt('completed');
    const id = (await report(app, customer, jobId)).body.dispute._id;
    const support = await createAdmin('CUSTOMER_SUPPORT');

    const list = await api(app).get('/api/admin/disputes?status=active').set(support.auth);
    expect(list.status).toBe(200);
    expect(list.body.disputes).toHaveLength(1);
    expect(list.body.disputes[0].customer.fullName).toBe('Sara Customer');

    const stats = await api(app).get('/api/admin/dashboard/stats').set(support.auth);
    expect(stats.body.stats.disputes).toEqual({ active: 1, unassigned: 1 });

    const assigned = await api(app).put(`/api/admin/disputes/${id}/assign`).set(support.auth).send({});
    expect(assigned.status).toBe(200);
    expect(assigned.body.dispute.status).toBe('under_review');

    expect((await api(app).put(`/api/admin/disputes/${id}/resolve`).set(support.auth).send({ outcome: 'rework_agreed', note: 'ok' })).status).toBe(400);
    expect((await api(app).put(`/api/admin/disputes/${id}/resolve`).set(support.auth).send({ outcome: 'refund', note: 'Refund issued to the customer.' })).status).toBe(400);

    const resolved = await api(app).put(`/api/admin/disputes/${id}/resolve`).set(support.auth)
      .send({ outcome: 'rework_agreed', note: 'The provider will return on Friday to replace the seal at no extra cost.' });
    expect(resolved.status).toBe(200);
    expect(resolved.body.dispute.status).toBe('resolved');
    expect(resolved.body.dispute.resolution.outcome).toBe('rework_agreed');

    const audits = await AuditLog.find({ targetId: id }).sort({ createdAt: 1 });
    expect(audits.map((a) => a.action)).toEqual(['dispute.assigned', 'dispute.resolved']);

    for (const who of [customer, provider]) {
      expect(await Notification.countDocuments({ recipient: who.user._id, title: 'Problem report resolved' })).toBe(1);
    }
    // Closed disputes take no more replies.
    expect((await api(app).post(`/api/disputes/${id}/comments`).set(customer.auth).send({ text: 'Thanks!' })).status).toBe(409);
  });

  it('refuses to assign to someone who cannot handle disputes', async () => {
    const { app, customer, jobId } = await jobAt('completed');
    const id = (await report(app, customer, jobId)).body.dispute._id;
    const support = await createAdmin('CUSTOMER_SUPPORT');
    const finance = await createAdmin('FINANCE_ADMIN');
    const res = await api(app).put(`/api/admin/disputes/${id}/assign`).set(support.auth).send({ assigneeId: String(finance.user._id) });
    expect(res.status).toBe(400);
    expect((await api(app).put(`/api/admin/disputes/${id}/assign`).set(finance.auth).send({})).status).toBe(403);
  });
});
