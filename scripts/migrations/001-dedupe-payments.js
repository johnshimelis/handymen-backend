#!/usr/bin/env node
/**
 * Migration 001 — one payment record per job.
 *
 * Before this release a provider could move a job completed -> in_progress ->
 * completed and create a second Payment record for the same job. This script:
 *   1. Reports every jobId with more than one Payment record.
 *   2. With --apply: keeps the earliest record (or the one marked completed, if any)
 *      and MOVES the others to the `payments_duplicates_archive` collection
 *      (nothing is deleted outright, so the step is reversible).
 *   3. With --apply: creates a unique index on payments.jobId.
 *
 * Default is a dry run. Take a database backup before using --apply in production.
 *   node scripts/migrations/001-dedupe-payments.js            # report only
 *   node scripts/migrations/001-dedupe-payments.js --apply    # archive duplicates + add index
 *
 * Rollback: copy documents back from payments_duplicates_archive and drop the
 * `jobId_1_unique` index.
 */
import 'dotenv/config';
import mongoose from 'mongoose';

const apply = process.argv.includes('--apply');

const main = async () => {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set');
  await mongoose.connect(process.env.MONGODB_URI);
  const db = mongoose.connection.db;
  const payments = db.collection('payments');
  const archive = db.collection('payments_duplicates_archive');

  const dupes = await payments
    .aggregate([
      { $sort: { createdAt: 1 } },
      { $group: { _id: '$jobId', ids: { $push: '$_id' }, statuses: { $push: '$status' }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
    ])
    .toArray();

  console.log(`${dupes.length} job(s) have duplicate payment records.`);
  let toArchive = 0;
  for (const d of dupes) {
    const keepIndex = Math.max(0, d.statuses.indexOf('completed'));
    const keep = d.ids[keepIndex];
    const extra = d.ids.filter((id) => !id.equals(keep));
    toArchive += extra.length;
    console.log(`  job ${d._id}: keep ${keep}, archive ${extra.join(', ')}`);
    if (apply) {
      const docs = await payments.find({ _id: { $in: extra } }).toArray();
      if (docs.length) {
        await archive.insertMany(docs.map((doc) => ({ ...doc, archivedAt: new Date(), archivedReason: 'duplicate payment for job' })));
        await payments.deleteMany({ _id: { $in: docs.map((doc) => doc._id) } });
      }
    }
  }

  if (!apply) {
    console.log(`Dry run: ${toArchive} record(s) would be archived. Re-run with --apply to change data.`);
    return;
  }

  await payments.createIndex({ jobId: 1 }, { unique: true, name: 'jobId_1_unique' });
  console.log(`Archived ${toArchive} record(s) and created unique index jobId_1_unique.`);
};

main()
  .catch((error) => {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
