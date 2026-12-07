import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { beforeAll, afterAll, afterEach } from 'vitest';
import { createApp } from '../app.js';
import User from '../models/User.js';
import Handyman from '../models/Handyman.js';
import { generateToken } from '../utils/generateToken.js';

/**
 * Start an isolated in-memory MongoDB for a test file and clear it between tests.
 * Returns a getter for a fresh Express app bound to that database.
 */
export const useTestDb = () => {
  let mongo;
  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  });
  afterEach(async () => {
    const collections = await mongoose.connection.db.collections();
    await Promise.all(collections.map((c) => c.deleteMany({})));
  });
  afterAll(async () => {
    await mongoose.disconnect();
    if (mongo) await mongo.stop();
  });
  return () => createApp();
};

let phoneCounter = 100000000;
export const nextPhone = () => `+251${String(phoneCounter++).padStart(9, '9')}`;

export const createUser = async (overrides = {}) => {
  const user = await User.create({
    phoneNumber: nextPhone(),
    fullName: 'Test User',
    role: 'customer',
    isVerified: true,
    ...overrides,
  });
  return { user, token: generateToken(user._id), auth: { Authorization: `Bearer ${generateToken(user._id)}` } };
};

export const createProvider = async (userOverrides = {}, profileOverrides = {}) => {
  const ctx = await createUser({ role: 'handyman', fullName: 'Test Provider', ...userOverrides });
  const handyman = await Handyman.create({
    userId: ctx.user._id,
    skillCategories: ['Plumbing'],
    experience: 5,
    serviceDescription: 'Pipe repairs and installations',
    basePrice: 500,
    priceType: 'per_job',
    location: { coordinates: [38.7578, 8.9806], areaName: 'Bole' },
    ...profileOverrides,
  });
  return { ...ctx, handyman };
};

export const createAdmin = (adminRole) => createUser({ role: 'admin', fullName: 'Admin', ...(adminRole ? { adminRole } : {}) });

export const jobPayload = (handymanId, overrides = {}) => ({
  handymanId: String(handymanId),
  category: 'Plumbing',
  description: 'Kitchen sink is leaking',
  location: { coordinates: [38.76, 8.98], address: 'Bole, Addis Ababa', areaName: 'Bole' },
  price: 500,
  ...overrides,
});

export const api = (app) => request(app);
