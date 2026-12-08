/**
 * Seed a LOCAL development database with demo accounts, providers and jobs.
 *
 *   MONGODB_URI=mongodb://127.0.0.1:27018/agelgay_dev node scripts/seed-dev.js
 *   ... --reset   # wipe the demo database first
 *
 * Refuses to run unless MONGODB_URI points at localhost/127.0.0.1 and NODE_ENV is not
 * production — it must never touch a shared or production database.
 * All accounts use the password printed at the end. Demo data only; no real people.
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import User from '../models/User.js';
import Handyman from '../models/Handyman.js';
import Job from '../models/Job.js';
import Payment from '../models/Payment.js';
import { splitCommission } from '../utils/money.js';

const PASSWORD = 'DemoPass123!';
const uri = process.env.MONGODB_URI || '';

// Extra hosts can be allowed explicitly, e.g. the "mongo" container in docker-compose.yml.
// Never set this to a shared or production database host.
const allowedHosts = ['localhost', '127.0.0.1', ...(process.env.SEED_ALLOWED_HOSTS || '').split(',').map((h) => h.trim()).filter(Boolean)];
const hostMatch = uri.match(/^mongodb:\/\/([^/:@]+)(:\d+)?\//);
const isLocal = Boolean(hostMatch && allowedHosts.includes(hostMatch[1]));
if (!isLocal || process.env.NODE_ENV === 'production') {
  console.error(`Refusing to seed: MONGODB_URI must be mongodb://<${allowedHosts.join('|')}>/… and NODE_ENV must not be production.`);
  process.exit(1);
}

const rate = Number(process.env.COMMISSION_RATE || 10);

const user = (fields) => User.create({ password: PASSWORD, isVerified: true, ...fields });

const main = async () => {
  await mongoose.connect(uri);
  if (process.argv.includes('--reset')) {
    await mongoose.connection.dropDatabase();
    console.log(`Dropped ${mongoose.connection.name}`);
  } else if (await User.countDocuments()) {
    console.log('Database already has users; run with --reset to start over.');
    return;
  }

  await user({ fullName: 'Demo Super Admin', email: 'admin@agelgay.local', phoneNumber: '+251900000001', role: 'admin', adminRole: 'SUPER_ADMIN' });
  await user({ fullName: 'Demo Verification Admin', email: 'verifier@agelgay.local', phoneNumber: '+251900000002', role: 'admin', adminRole: 'PROVIDER_VERIFICATION_ADMIN' });
  await user({ fullName: 'Demo Support Agent', email: 'support@agelgay.local', phoneNumber: '+251900000003', role: 'admin', adminRole: 'CUSTOMER_SUPPORT' });
  const customer = await user({ fullName: 'Demo Customer', email: 'customer@agelgay.local', phoneNumber: '+251900000010', role: 'customer' });
  const customer2 = await user({ fullName: 'Second Customer', email: 'customer2@agelgay.local', phoneNumber: '+251900000011', role: 'customer' });

  const providers = [
    { name: 'Demo Plumber', email: 'plumber@agelgay.local', phone: '+251900000020', skills: ['Plumbing'], area: 'Bole', coords: [38.7895, 8.9956], price: 500, priceType: 'per_job', status: 'APPROVED' },
    { name: 'Demo Electrician', email: 'electrician@agelgay.local', phone: '+251900000021', skills: ['Electrical'], area: 'Kazanchis', coords: [38.7611, 9.0157], price: 350, priceType: 'per_hour', status: 'SUBMITTED' },
    { name: 'Demo Painter', email: 'painter@agelgay.local', phone: '+251900000022', skills: ['Painting', 'Carpentry'], area: 'Piassa', coords: [38.7469, 9.0348], price: 0, priceType: 'in_agreement', status: 'UNDER_REVIEW' },
    { name: 'Demo Cleaner', email: 'cleaner@agelgay.local', phone: '+251900000023', skills: ['Home Cleaning'], area: 'CMC', coords: [38.8434, 9.0189], price: 400, priceType: 'per_job', status: 'ADDITIONAL_INFORMATION_REQUIRED', note: 'Please add the areas you cover and your weekend availability.' },
  ];

  const profiles = {};
  for (const p of providers) {
    const u = await user({ fullName: p.name, email: p.email, phoneNumber: p.phone, role: 'handyman' });
    profiles[p.email] = await Handyman.create({
      userId: u._id,
      skillCategories: p.skills,
      experience: 5,
      serviceDescription: `${p.skills.join(' and ')} work in and around ${p.area}. Demo profile.`,
      basePrice: p.price,
      priceType: p.priceType,
      availability: { days: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] },
      location: { areaName: p.area, coordinates: p.coords, address: `${p.area}, Addis Ababa` },
      isActive: true,
      isVerified: p.status === 'APPROVED',
      verificationStatus: p.status,
      verificationNote: p.note,
      verificationUpdatedAt: new Date(),
    });
  }

  const plumber = profiles['plumber@agelgay.local'];
  const electrician = profiles['electrician@agelgay.local'];
  const now = Date.now();
  const hoursAgo = (h) => new Date(now - h * 3600_000);

  const job = async (cust, handyman, { status, price, description, history, extra = {} }) => {
    const { commission } = splitCommission(price, rate);
    return Job.create({
      customerId: cust._id,
      handymanId: handyman._id,
      category: handyman.skillCategories[0],
      description,
      price,
      commission,
      location: { coordinates: handyman.location.coordinates, address: `${handyman.location.areaName}, Addis Ababa`, areaName: handyman.location.areaName },
      status,
      statusHistory: history,
      ...extra,
    });
  };
  const h = (from, to, actor, hrs, note) => ({ from, to, actor, at: hoursAgo(hrs), note });

  await job(customer, plumber, { status: 'requested', price: 600, description: 'Kitchen sink is leaking under the cabinet.', history: [h(null, 'requested', 'customer', 2)] });
  await job(customer, electrician, { status: 'accepted', price: 700, description: 'Install two ceiling lights in the living room.', history: [h(null, 'requested', 'customer', 30), h('requested', 'accepted', 'provider', 28)] });
  await job(customer2, plumber, {
    status: 'in_progress', price: 900, description: 'Replace bathroom water heater valve.',
    history: [h(null, 'requested', 'customer', 50), h('requested', 'accepted', 'provider', 49), h('accepted', 'in_progress', 'provider', 3)],
  });
  const done = await job(customer, plumber, {
    status: 'completed', price: 1200, description: 'Fix low water pressure in shower.',
    history: [h(null, 'requested', 'customer', 120), h('requested', 'accepted', 'provider', 118), h('accepted', 'in_progress', 'provider', 100), h('in_progress', 'completed', 'provider', 96)],
    extra: { completedAt: hoursAgo(96), customerConfirmedAt: hoursAgo(90) },
  });
  const disputed = await job(customer2, plumber, {
    status: 'completed', price: 800, description: 'Unblock kitchen drain.',
    history: [h(null, 'requested', 'customer', 80), h('requested', 'accepted', 'provider', 79), h('accepted', 'in_progress', 'provider', 75), h('in_progress', 'completed', 'provider', 74)],
    extra: { completedAt: hoursAgo(74), customerIssueReport: { reportedAt: hoursAgo(70), description: 'The drain blocked again the next morning.' } },
  });
  await job(customer, electrician, { status: 'cancelled', price: 300, description: 'Check a tripping breaker.', history: [h(null, 'requested', 'customer', 200), h('requested', 'cancelled', 'customer', 199, 'No longer needed')], extra: { cancelledAt: hoursAgo(199) } });

  for (const j of [done, disputed]) {
    const split = splitCommission(j.price, rate);
    await Payment.create({
      jobId: j._id, customerId: j.customerId, handymanId: j.handymanId,
      amount: split.amount, commission: split.commission, handymanEarning: split.providerEarning,
      status: j === done ? 'completed' : 'pending', paymentMethod: 'cash', source: 'job_completion',
      paidAt: j === done ? hoursAgo(90) : undefined,
    });
  }
  await Handyman.updateOne({ _id: plumber._id }, { $set: { totalJobs: 4, completedJobs: 2 } });

  console.log('\nSeeded demo data. Log in with email + password:');
  for (const e of ['admin', 'verifier', 'support', 'customer', 'plumber', 'electrician', 'cleaner']) console.log(`  ${e}@agelgay.local`);
  console.log(`  password: ${PASSWORD}\n`);
};

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
