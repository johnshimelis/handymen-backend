#!/usr/bin/env node
/**
 * Migration 003 — turn existing job problem reports into disputes.
 *
 * Before disputes existed, `Job.customerIssueReport` recorded a customer's
 * problem with finished work but had no workflow. This creates one dispute
 * (status "open", category "quality") for every job that has a report and no
 * dispute yet. Jobs are never modified. Idempotent: re-running skips jobs that
 * already have a dispute.
 *
 *   node scripts/migrations/003-backfill-disputes.js          # report only
 *   node scripts/migrations/003-backfill-disputes.js --apply
 *
 * Rollback: db.disputes.deleteMany({ backfilledAt: { $exists: true } })
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import Dispute from '../../models/Dispute.js';

const apply = process.argv.includes('--apply');

const main = async () => {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set');
  await mongoose.connect(process.env.MONGODB_URI);
  const jobs = mongoose.connection.db.collection('jobs');
  const handymen = mongoose.connection.db.collection('handymen');

  const reported = await jobs.find({ 'customerIssueReport.reportedAt': { $exists: true } }).toArray();
  const existing = new Set((await Dispute.find({ job: { $in: reported.map((j) => j._id) } }).distinct('job')).map(String));
  const todo = reported.filter((j) => !existing.has(String(j._id)));
  console.log(`Jobs with a problem report: ${reported.length}; already have a dispute: ${existing.size}; to create: ${todo.length}`);

  if (!apply) {
    console.log('Dry run: no changes written. Re-run with --apply.');
    return;
  }

  let created = 0;
  for (const job of todo) {
    const handyman = await handymen.findOne({ _id: job.handymanId }, { projection: { userId: 1 } });
    const description = (job.customerIssueReport.description || 'Problem reported before disputes existed.').padEnd(10, '.');
    if (!handyman?.userId) {
      console.warn(`Skipping job ${job._id}: provider not found`);
      continue;
    }
    await Dispute.collection.insertOne({
      ...new Dispute({
        job: job._id,
        customer: job.customerId,
        provider: handyman.userId,
        openedBy: job.customerId,
        openedByRole: 'customer',
        category: 'quality',
        requestedOutcome: 'other',
        description,
        timeline: [{ kind: 'opened', by: job.customerId, role: 'customer', text: description, at: job.customerIssueReport.reportedAt }],
      }).toObject(),
      createdAt: job.customerIssueReport.reportedAt,
      updatedAt: new Date(),
      backfilledAt: new Date(),
    });
    created += 1;
  }
  console.log(`Created ${created} dispute(s).`);
};

main()
  .catch((error) => {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
