/**
 * Create any missing MongoDB indexes declared in the Mongoose models.
 *
 *   npm run db:indexes            # report only (dry run)
 *   npm run db:indexes -- --apply # create missing indexes
 *
 * Only creates indexes. It never drops an index or touches documents, so it is
 * safe to run against production after a backup. Index builds on large
 * collections can take time; run it during a quiet period.
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import AuditLog from '../models/AuditLog.js';
import ContactMessage from '../models/ContactMessage.js';
import Handyman from '../models/Handyman.js';
import Job from '../models/Job.js';
import Message from '../models/Message.js';
import Notification from '../models/Notification.js';
import Payment from '../models/Payment.js';
import Rating from '../models/Rating.js';
import User from '../models/User.js';

const apply = process.argv.includes('--apply');
const models = [User, Handyman, Job, Rating, Message, Notification, Payment, AuditLog, ContactMessage];

const keyOf = (spec) => JSON.stringify(spec);

const main = async () => {
  if (!process.env.MONGODB_URI) {
    console.error('MONGODB_URI is not set');
    process.exit(1);
  }
  await mongoose.connect(process.env.MONGODB_URI, { autoIndex: false });
  console.log(`Connected to ${mongoose.connection.name}. Mode: ${apply ? 'APPLY' : 'dry run'}`);

  let missingTotal = 0;
  for (const model of models) {
    const declared = model.schema.indexes(); // [[spec, options], ...]
    let existing = [];
    try {
      existing = await model.collection.indexes();
    } catch {
      existing = []; // collection does not exist yet
    }
    const have = new Set(existing.map((i) => keyOf(i.key)));
    const missing = declared.filter(([spec]) => !have.has(keyOf(spec)));
    missingTotal += missing.length;
    console.log(`${model.modelName.padEnd(15)} declared ${declared.length}, missing ${missing.length}`);
    for (const [spec, opts] of missing) console.log(`   - ${keyOf(spec)} ${opts?.unique ? '(unique)' : ''}`);
    if (apply && missing.length) await model.createIndexes();
  }

  console.log(missingTotal === 0 ? 'All declared indexes exist.' : apply ? 'Missing indexes created.' : 'Re-run with --apply to create them.');
  await mongoose.disconnect();
};

main().catch(async (e) => {
  console.error(e);
  await mongoose.disconnect();
  process.exit(1);
});
