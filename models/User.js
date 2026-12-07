import crypto from 'crypto';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { ADMIN_ROLE_NAMES } from '../config/permissions.js';

export const BCRYPT_ROUNDS = 12;
export const SELF_SERVICE_ROLES = ['customer', 'handyman'];

const hashOtp = (code) => crypto.createHash('sha256').update(String(code)).digest('hex');

/**
 * User Schema
 * Base user model for all roles (Customer, Handyman, Admin)
 */
const userSchema = new mongoose.Schema(
  {
    phoneNumber: {
      type: String,
      required: false, // Optional if using Google auth
      unique: true,
      sparse: true, // Allows multiple null values
      trim: true,
      match: [/^\+251[0-9]{9}$/, 'Please enter a valid Ethiopian phone number (+251XXXXXXXXX)'],
    },
    googleId: {
      type: String,
      unique: true,
      sparse: true,
    },
    email: {
      type: String,
      trim: true,
      lowercase: true,
      sparse: true,
      match: [/^\S+@\S+\.\S+$/, 'Please enter a valid email address'],
    },
    password: {
      type: String,
      required: false, // Optional if using OTP or Google auth
      minlength: [6, 'Password must be at least 6 characters'],
      select: false,
    },
    fullName: {
      type: String,
      required: false,
      trim: true,
      default: '',
    },
    role: {
      type: String,
      enum: ['customer', 'handyman', 'admin'],
      default: 'customer',
      required: true,
    },
    // Narrows admin permissions; see config/permissions.js. Ignored unless role === 'admin'.
    adminRole: {
      type: String,
      enum: ADMIN_ROLE_NAMES,
      required: false,
    },
    isVerified: {
      type: Boolean,
      default: false,
    },
    // One-time password state. The code itself is never stored, only its SHA-256 hash.
    otp: {
      codeHash: { type: String, select: false },
      expiresAt: Date,
      attempts: { type: Number, default: 0 },
      lastSentAt: Date,
    },
    // Signup details submitted before the phone number was verified.
    // Applied only when the OTP is verified, so an unauthenticated request can
    // never change the password, email or role of an existing account.
    pendingRegistration: {
      type: {
        fullName: String,
        email: String,
        passwordHash: String,
        role: { type: String, enum: SELF_SERVICE_ROLES },
        requestedAt: Date,
      },
      select: false,
      required: false,
      default: undefined,
    },
    profilePhoto: {
      type: String,
      default: '',
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    isBlocked: {
      type: Boolean,
      default: false,
    },
    blockReason: {
      type: String,
      trim: true,
      maxlength: 500,
    },
    blockedAt: Date,
  },
  {
    timestamps: true,
  }
);

userSchema.index({ role: 1, createdAt: -1 });

// Hash password before saving (unless the controller already supplied a hash).
userSchema.pre('save', async function (next) {
  if (!this.isModified('password') || !this.password) return next();
  if (this.$locals.passwordAlreadyHashed) return next();
  try {
    this.password = await bcrypt.hash(this.password, BCRYPT_ROUNDS);
    next();
  } catch (error) {
    next(error);
  }
});

userSchema.methods.comparePassword = async function (enteredPassword) {
  if (!this.password || typeof enteredPassword !== 'string') return false;
  return bcrypt.compare(enteredPassword, this.password);
};

/**
 * Check an entered OTP. Requires the document to be loaded with `+otp.codeHash`.
 * Uses a constant-time comparison. Does not mutate attempts; the caller does.
 */
userSchema.methods.compareOTP = function (enteredOTP) {
  if (!this.otp?.codeHash || !this.otp?.expiresAt) return false;
  if (this.otp.expiresAt <= new Date()) return false;
  if (typeof enteredOTP !== 'string' || !/^\d{6}$/.test(enteredOTP)) return false;
  const a = Buffer.from(hashOtp(enteredOTP), 'hex');
  const b = Buffer.from(this.otp.codeHash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

/** Generate a fresh 6-digit OTP, store only its hash, and return the plain code. */
userSchema.methods.generateOTP = function (ttlMinutes = 10) {
  const otp = crypto.randomInt(100000, 1000000).toString();
  this.otp = {
    codeHash: hashOtp(otp),
    expiresAt: new Date(Date.now() + ttlMinutes * 60 * 1000),
    attempts: 0,
    lastSentAt: new Date(),
  };
  return otp;
};

userSchema.methods.clearOTP = function () {
  this.otp = undefined;
};

/** Public-safe representation used in auth responses. */
userSchema.methods.toAuthJSON = function () {
  return {
    id: this._id,
    phoneNumber: this.phoneNumber,
    fullName: this.fullName,
    email: this.email,
    role: this.role,
    ...(this.role === 'admin' ? { adminRole: this.adminRole || 'SUPER_ADMIN' } : {}),
    profilePhoto: this.profilePhoto,
    isVerified: this.isVerified,
  };
};

export default mongoose.model('User', userSchema);
