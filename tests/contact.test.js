import { describe, it, expect } from 'vitest';
import ContactMessage from '../models/ContactMessage.js';
import AuditLog from '../models/AuditLog.js';
import { useTestDb, api, createUser, createAdmin } from './helpers.js';

const getApp = useTestDb();

const valid = { name: 'Abebe Kebede', email: 'abebe@example.com', topic: 'booking', message: 'My plumber has not arrived yet, please help.' };

describe('public contact form', () => {
  it('stores a valid message from a guest', async () => {
    const res = await api(getApp()).post('/api/contact').send(valid);
    expect(res.status).toBe(201);
    const saved = await ContactMessage.findById(res.body.id);
    expect(saved.status).toBe('new');
    expect(saved.email).toBe('abebe@example.com');
    expect(saved.userId).toBeUndefined();
  });

  it('links the message to a signed-in user', async () => {
    const customer = await createUser();
    const res = await api(getApp()).post('/api/contact').set(customer.auth).send(valid);
    expect(res.status).toBe(201);
    const saved = await ContactMessage.findById(res.body.id);
    expect(String(saved.userId)).toBe(String(customer.user._id));
  });

  it('treats an invalid token as a guest instead of failing', async () => {
    const res = await api(getApp()).post('/api/contact').set({ Authorization: 'Bearer nonsense' }).send(valid);
    expect(res.status).toBe(201);
  });

  it('validates name, email, phone and message length', async () => {
    const app = getApp();
    expect((await api(app).post('/api/contact').send({ ...valid, name: '' })).status).toBe(400);
    expect((await api(app).post('/api/contact').send({ ...valid, email: 'not-an-email' })).status).toBe(400);
    expect((await api(app).post('/api/contact').send({ ...valid, phone: 'call me' })).status).toBe(400);
    expect((await api(app).post('/api/contact').send({ ...valid, message: 'short' })).status).toBe(400);
    expect(await ContactMessage.countDocuments()).toBe(0);
  });

  it('silently drops honeypot submissions and ignores unknown topics', async () => {
    const app = getApp();
    expect((await api(app).post('/api/contact').send({ ...valid, website: 'http://spam' })).status).toBe(201);
    expect(await ContactMessage.countDocuments()).toBe(0);
    const res = await api(app).post('/api/contact').send({ ...valid, topic: '$where' });
    expect((await ContactMessage.findById(res.body.id)).topic).toBe('general');
  });
});

describe('support inbox', () => {
  it('is limited to admins with the support permission', async () => {
    const app = getApp();
    const customer = await createUser();
    const verifier = await createAdmin('PROVIDER_VERIFICATION_ADMIN');
    expect((await api(app).get('/api/admin/contact-messages')).status).toBe(401);
    expect((await api(app).get('/api/admin/contact-messages').set(customer.auth)).status).toBe(403);
    expect((await api(app).get('/api/admin/contact-messages').set(verifier.auth)).status).toBe(403);
  });

  it('lists messages and records status changes in the audit log', async () => {
    const app = getApp();
    const support = await createAdmin('CUSTOMER_SUPPORT');
    const { body } = await api(app).post('/api/contact').send(valid);

    const list = await api(app).get('/api/admin/contact-messages').set(support.auth);
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(1);
    expect(list.body.open).toBe(1);

    const upd = await api(app)
      .patch(`/api/admin/contact-messages/${body.id}`)
      .set(support.auth)
      .send({ status: 'resolved', staffNote: 'Called the customer, provider rescheduled.' });
    expect(upd.status).toBe(200);
    expect(upd.body.message.status).toBe('resolved');
    expect(upd.body.message.handledBy.fullName).toBeTruthy();

    const audit = await AuditLog.findOne({ action: 'support.message.update' });
    expect(audit.before.status).toBe('new');
    expect(audit.after.status).toBe('resolved');

    const open = await api(app).get('/api/admin/contact-messages?status=new').set(support.auth);
    expect(open.body.total).toBe(0);
  });

  it('rejects invalid updates', async () => {
    const app = getApp();
    const support = await createAdmin('CUSTOMER_SUPPORT');
    const { body } = await api(app).post('/api/contact').send(valid);
    expect((await api(app).patch(`/api/admin/contact-messages/${body.id}`).set(support.auth).send({ status: 'deleted' })).status).toBe(400);
    expect((await api(app).patch(`/api/admin/contact-messages/${body.id}`).set(support.auth).send({})).status).toBe(400);
    expect((await api(app).patch('/api/admin/contact-messages/123').set(support.auth).send({ status: 'resolved' })).status).toBe(400);
  });
});
