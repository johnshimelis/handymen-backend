#!/usr/bin/env node
/**
 * Grant admin access to an EXISTING, verified user account.
 *
 * Admin can no longer be self-assigned through the public signup API, so this
 * script (run by an operator with database access) is the only way to create
 * administrators. Every change is written to the audit log.
 *
 * Usage:
 *   node scripts/create-admin.js --phone +2519XXXXXXXX --role SUPER_ADMIN --reason "Initial operator"
 *   node scripts/create-admin.js --email ops@example.com --role PROVIDER_VERIFICATION_ADMIN --reason "..."
 *   node scripts/create-admin.js --list
 *
 * Add --dry-run to print what would change without writing.
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import User from '../models/User.js';
import AuditLog from '../models/AuditLog.js';
import { ADMIN_ROLE_NAMES } from '../config/permissions.js';

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const has = (name) => args.includes(`--${name}`);

const main = async () => {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set');
  await mongoose.connect(process.env.MONGODB_URI);

  if (has('list')) {
    const admins = await User.find({ role: 'admin' }).select('fullName email phoneNumber adminRole createdAt');
    for (const a of admins) {
      console.log(`${a._id}  ${a.adminRole || 'SUPER_ADMIN (implicit)'}  ${a.fullName || ''}  ${a.email || ''}  ${a.phoneNumber || ''}`);
    }
    return;
  }

  const phone = flag('phone');
  const email = flag('email');
  const role = flag('role');
  const reason = flag('reason');

  if (!phone && !email) throw new Error('Provide --phone or --email of an existing user');
  if (!ADMIN_ROLE_NAMES.includes(role)) throw new Error(`--role must be one of: ${ADMIN_ROLE_NAMES.join(', ')}`);
  if (!reason || reason.length < 5) throw new Error('--reason (at least 5 characters) is required for the audit log');

  const user = await User.findOne(phone ? { phoneNumber: phone } : { email: email.toLowerCase() });
  if (!user) throw new Error('No user found. The person must sign up and verify their account first.');
  if (!user.isVerified) throw new Error('User has not verified their account yet.');

  const before = { role: user.role, adminRole: user.adminRole };
  console.log(`User ${user._id} (${user.fullName || 'no name'}): ${before.role}/${before.adminRole || '-'} -> admin/${role}`);
  if (has('dry-run')) {
    console.log('Dry run: no changes written.');
    return;
  }

  user.role = 'admin';
  user.adminRole = role;
  await user.save();
  await AuditLog.create({
    actor: user._id,
    actorRole: 'system:create-admin-script',
    action: 'admin.role.grant',
    targetType: 'User',
    targetId: user._id,
    reason,
    before,
    after: { role: 'admin', adminRole: role },
  });
  console.log('Done. The change has been recorded in the audit log.');
};

main()
  .catch((error) => {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
