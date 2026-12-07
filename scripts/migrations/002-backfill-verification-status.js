#!/usr/bin/env node
/**
 * Migration 002 — backfill Handyman.verificationStatus.
 *
 * Sets verificationStatus ONLY on documents where it is missing:
 *   isVerified: true  -> APPROVED
 *   isVerified: false -> SUBMITTED   (existing profiles enter the review queue)
 * Existing values are never overwritten, so the script is idempotent.
 * The application already treats missing values this way, so running it is optional
 * but makes queries and reporting simpler.
 *
 *   node scripts/migrations/002-backfill-verification-status.js          # report only
 *   node scripts/migrations/002-backfill-verification-status.js --apply
 *
 * Rollback: db.handymen.updateMany({ verificationBackfilledAt: { $exists: true } },
 *            { $unset: { verificationStatus: 1, verificationBackfilledAt: 1 } })
 */
import 'dotenv/config';
import mongoose from 'mongoose';

const apply = process.argv.includes('--apply');

const main = async () => {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set');
  await mongoose.connect(process.env.MONGODB_URI);
  const handymen = mongoose.connection.db.collection('handymen');

  const missingApproved = await handymen.countDocuments({ verificationStatus: { $exists: false }, isVerified: true });
  const missingPending = await handymen.countDocuments({ verificationStatus: { $exists: false }, isVerified: { $ne: true } });
  console.log(`Missing verificationStatus: ${missingApproved} verified -> APPROVED, ${missingPending} unverified -> SUBMITTED`);

  if (!apply) {
    console.log('Dry run: no changes written. Re-run with --apply.');
    return;
  }

  const now = new Date();
  const a = await handymen.updateMany(
    { verificationStatus: { $exists: false }, isVerified: true },
    { $set: { verificationStatus: 'APPROVED', verificationUpdatedAt: now, verificationBackfilledAt: now } }
  );
  const b = await handymen.updateMany(
    { verificationStatus: { $exists: false }, isVerified: { $ne: true } },
    { $set: { verificationStatus: 'SUBMITTED', verificationUpdatedAt: now, verificationBackfilledAt: now } }
  );
  console.log(`Updated ${a.modifiedCount + b.modifiedCount} document(s).`);
};

main()
  .catch((error) => {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
