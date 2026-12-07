import { describe, it, expect } from 'vitest';
import Message from '../models/Message.js';
import { useTestDb, api, createUser, createProvider, jobPayload } from './helpers.js';

const getApp = useTestDb();

const setup = async () => {
  const app = getApp();
  const customer = await createUser();
  const provider = await createProvider();
  const created = await api(app).post('/api/jobs').set(customer.auth).send(jobPayload(provider.handyman._id));
  return { app, customer, provider, jobId: created.body.job._id };
};

describe('job conversations', () => {
  it('lets the two participants exchange messages; recipient is derived server-side', async () => {
    const { app, customer, provider, jobId } = await setup();
    const sent = await api(app).post('/api/messages').set(customer.auth).send({ jobId, text: 'When can you come?' });
    expect(sent.status).toBe(201);
    expect(String(sent.body.message.recipient)).toBe(String(provider.user._id));

    const reply = await api(app).post('/api/messages').set(provider.auth).send({ jobId, recipientId: String(customer.user._id), text: 'Tomorrow 9am' });
    expect(reply.status).toBe(201);

    const thread = await api(app).get(`/api/messages/job/${jobId}`).set(provider.auth);
    expect(thread.status).toBe(200);
    expect(thread.body.messages.map((m) => m.text)).toEqual(['When can you come?', 'Tomorrow 9am']);
  });

  it('does not let outsiders read a conversation (IDOR regression)', async () => {
    const { app, customer, jobId } = await setup();
    await api(app).post('/api/messages').set(customer.auth).send({ jobId, text: 'My address is ...' });
    const stranger = await createUser();
    const res = await api(app).get(`/api/messages/job/${jobId}`).set(stranger.auth);
    expect(res.status).toBe(403);
    expect(res.body.messages).toBeUndefined();
  });

  it('does not let outsiders post into a conversation or message arbitrary users', async () => {
    const { app, customer, jobId } = await setup();
    const stranger = await createUser();
    const res = await api(app).post('/api/messages').set(stranger.auth).send({ jobId, recipientId: String(customer.user._id), text: 'spam' });
    expect(res.status).toBe(403);

    const victim = await createUser();
    const spoof = await api(app).post('/api/messages').set(customer.auth).send({ jobId, recipientId: String(victim.user._id), text: 'hi' });
    expect(spoof.status).toBe(403);
    expect(await Message.countDocuments()).toBe(0);
  });

  it('rejects empty and oversized messages', async () => {
    const { app, customer, jobId } = await setup();
    expect((await api(app).post('/api/messages').set(customer.auth).send({ jobId, text: '   ' })).status).toBe(400);
    expect((await api(app).post('/api/messages').set(customer.auth).send({ jobId, text: 'x'.repeat(4001) })).status).toBe(400);
  });
});
