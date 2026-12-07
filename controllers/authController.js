import bcrypt from 'bcryptjs';
import User, { BCRYPT_ROUNDS, SELF_SERVICE_ROLES } from '../models/User.js';
import { generateToken } from '../utils/generateToken.js';
import { getConfig } from '../config/env.js';
import { sendSms, SmsNotConfiguredError } from '../services/sms.js';
import { serverError, badRequest } from '../utils/http.js';

const PHONE_RE = /^\+251[0-9]{9}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const normalizePhone = (value) => (typeof value === 'string' ? value.replace(/[\s-]/g, '') : '');
const normalizeEmail = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '');

/**
 * Validate optional signup fields. Returns { error } or { data }.
 * Admin can never be requested through public endpoints.
 */
const validateSignupFields = async ({ fullName, email, password, role }, excludeUserId) => {
  const data = {};
  if (fullName !== undefined && fullName !== null && fullName !== '') {
    if (typeof fullName !== 'string' || fullName.trim().length > 120) return { error: 'Full name is invalid' };
    data.fullName = fullName.trim();
  }
  if (email) {
    const e = normalizeEmail(email);
    if (!EMAIL_RE.test(e)) return { error: 'Please enter a valid email address' };
    const taken = await User.exists({ email: e, ...(excludeUserId ? { _id: { $ne: excludeUserId } } : {}) });
    if (taken) return { error: 'This email is already registered to another account' };
    data.email = e;
  }
  if (password !== undefined && password !== null && password !== '') {
    if (typeof password !== 'string' || password.length < 6 || password.length > 128) {
      return { error: 'Password must be between 6 and 128 characters' };
    }
    data.password = password;
  }
  if (role !== undefined && role !== null && role !== '') {
    if (!SELF_SERVICE_ROLES.includes(role)) return { error: 'Invalid role' };
    data.role = role;
  }
  return { data };
};

/**
 * POST /auth/send-otp and /auth/signup
 *
 * Issues a one-time code for the phone number. For a phone that has never been
 * verified, signup details (name, email, password, role) are held as a pending
 * registration and applied only after the code is verified. For an already
 * verified account the request can only trigger a login code: it never changes
 * the account's password, email, name or role.
 */
export const sendOTP = async (req, res) => {
  try {
    const config = getConfig();
    const phoneNumber = normalizePhone(req.body.phoneNumber);

    if (!PHONE_RE.test(phoneNumber)) {
      return badRequest(res, 'Please enter a valid Ethiopian phone number (+251XXXXXXXXX)');
    }

    let user = await User.findOne({ phoneNumber }).select('+otp.codeHash');
    const isNewUser = !user;
    const isVerifiedAccount = Boolean(user?.isVerified);

    // Per-phone resend cooldown (in addition to the per-IP rate limiter).
    if (user?.otp?.lastSentAt) {
      const elapsed = (Date.now() - new Date(user.otp.lastSentAt).getTime()) / 1000;
      if (elapsed < config.otp.resendCooldownSeconds) {
        return res.status(429).json({
          success: false,
          message: `Please wait ${Math.ceil(config.otp.resendCooldownSeconds - elapsed)} seconds before requesting another code.`,
        });
      }
    }

    let pending;
    if (!isVerifiedAccount) {
      const { error, data } = await validateSignupFields(req.body, user?._id);
      if (error) return badRequest(res, error);
      const hasDetails = Object.keys(data).length > 0;
      if (hasDetails) {
        pending = {
          fullName: data.fullName,
          email: data.email,
          role: data.role,
          passwordHash: data.password ? await bcrypt.hash(data.password, BCRYPT_ROUNDS) : undefined,
          requestedAt: new Date(),
        };
      }
    }

    if (!user) {
      user = new User({ phoneNumber, role: 'customer', fullName: '' });
    }
    // The most recent unverified signup request replaces any earlier one.
    if (!isVerifiedAccount) {
      user.pendingRegistration = pending;
    }

    const otp = user.generateOTP(config.otp.ttlMinutes);

    let delivery = { delivered: false, provider: 'none' };
    try {
      delivery = await sendSms({ to: phoneNumber, body: `Your Agelgay verification code is ${otp}. It expires in ${config.otp.ttlMinutes} minutes.` });
    } catch (smsError) {
      if (!(smsError instanceof SmsNotConfiguredError) || !config.otp.echoInResponse) {
        // No way to get the code to the user: do not save a code nobody can receive, and say so.
        console.error('OTP delivery failed:', smsError.message);
        return res.status(503).json({
          success: false,
          message: 'We cannot send verification codes right now. Please sign in with Google or email instead.',
        });
      }
    }

    await user.save();

    res.status(200).json({
      success: true,
      message: isNewUser
        ? 'Verification code issued. Please verify to complete registration.'
        : isVerifiedAccount
          ? 'This phone number is already registered. A login code has been issued.'
          : 'Verification code issued.',
      existingAccount: isVerifiedAccount,
      delivered: Boolean(delivery.delivered),
      // Development/test only (see config.otp.echoInResponse). Never enabled in production.
      otp: config.otp.echoInResponse ? otp : undefined,
    });
  } catch (error) {
    if (error.code === 11000) {
      return badRequest(res, 'This phone number or email is already registered. Please login instead.');
    }
    return serverError(res, error, 'Failed to send OTP', 'sendOTP');
  }
};

/**
 * POST /auth/verify-otp
 * Verifies the code, applies any pending registration, and returns a JWT.
 * Signup fields may also be sent with this request; they take precedence over
 * the pending registration and are only accepted for not-yet-verified phones.
 */
export const verifyOTP = async (req, res) => {
  try {
    const config = getConfig();
    const phoneNumber = normalizePhone(req.body.phoneNumber);
    const otp = typeof req.body.otp === 'string' ? req.body.otp.trim() : String(req.body.otp ?? '');

    if (!PHONE_RE.test(phoneNumber)) {
      return badRequest(res, 'Please enter a valid Ethiopian phone number (+251XXXXXXXXX)');
    }

    const user = await User.findOne({ phoneNumber }).select('+otp.codeHash +pendingRegistration');

    if (!user || !user.otp?.codeHash) {
      return badRequest(res, 'Invalid or expired OTP');
    }

    if ((user.otp.attempts || 0) >= config.otp.maxAttempts) {
      user.clearOTP();
      await user.save();
      return res.status(429).json({ success: false, message: 'Too many incorrect attempts. Please request a new code.' });
    }

    if (!user.compareOTP(otp)) {
      user.otp.attempts = (user.otp.attempts || 0) + 1;
      await user.save();
      return badRequest(res, 'Invalid or expired OTP');
    }

    const wasVerified = user.isVerified;
    if (!wasVerified) {
      const { error, data } = await validateSignupFields(req.body, user._id);
      if (error) return badRequest(res, error);
      const pending = user.pendingRegistration || {};

      const fullName = data.fullName ?? pending.fullName;
      const email = data.email ?? pending.email;
      const role = data.role ?? pending.role;
      if (fullName) user.fullName = fullName;
      if (email) {
        if (await User.exists({ email, _id: { $ne: user._id } })) {
          return badRequest(res, 'This email is already registered to another account');
        }
        user.email = email;
      }
      if (role) user.role = role;
      if (data.password) {
        user.password = data.password;
      } else if (pending.passwordHash) {
        user.password = pending.passwordHash;
        user.$locals.passwordAlreadyHashed = true;
      }
    }

    user.isVerified = true;
    user.clearOTP();
    user.pendingRegistration = undefined;
    await user.save();

    const token = generateToken(user._id);
    const isNewUser = !user.fullName || user.fullName.trim() === '';

    res.status(200).json({
      success: true,
      message: isNewUser ? 'Registration successful' : 'Login successful',
      token,
      user: user.toAuthJSON(),
    });
  } catch (error) {
    return serverError(res, error, 'Failed to verify OTP', 'verifyOTP');
  }
};

/**
 * POST /auth/login (email + password)
 */
export const loginWithPassword = async (req, res) => {
  try {
    const email = normalizeEmail(req.body.email);
    const { password } = req.body;

    if (!email || typeof password !== 'string' || !password) {
      return badRequest(res, 'Email and password are required');
    }

    const user = await User.findOne({ email }).select('+password');

    // Same response for unknown email and wrong password to avoid account enumeration.
    const ok = user && user.password ? await user.comparePassword(password) : false;
    if (!ok) {
      return res.status(401).json({ success: false, message: 'Invalid email or password' });
    }

    if (user.isBlocked || !user.isActive) {
      return res.status(403).json({ success: false, message: 'Account is blocked. Please contact support.' });
    }

    const token = generateToken(user._id);
    res.status(200).json({
      success: true,
      message: 'Login successful',
      token,
      user: user.toAuthJSON(),
    });
  } catch (error) {
    return serverError(res, error, 'Failed to login', 'loginWithPassword');
  }
};

/**
 * PUT /auth/password (authenticated)
 * Set or change the account password. Changing an existing password requires the current one.
 */
export const changePassword = async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (typeof newPassword !== 'string' || newPassword.length < 8 || newPassword.length > 128) {
      return badRequest(res, 'New password must be between 8 and 128 characters');
    }
    const user = await User.findById(req.user._id).select('+password');
    if (user.password) {
      const ok = await user.comparePassword(currentPassword);
      if (!ok) return res.status(401).json({ success: false, message: 'Current password is incorrect' });
    }
    user.password = newPassword;
    await user.save();
    res.status(200).json({ success: true, message: 'Password updated' });
  } catch (error) {
    return serverError(res, error, 'Failed to update password', 'changePassword');
  }
};

/**
 * GET /auth/profile
 */
export const getProfile = async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    res.status(200).json({ success: true, user: user.toAuthJSON() });
  } catch (error) {
    return serverError(res, error, 'Failed to get profile', 'getProfile');
  }
};

const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const DATA_URL_RE = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/;

/** Accept an https URL or a base64 data URL of an allowed image type within the size limit. */
const validateProfilePhoto = (value) => {
  if (typeof value !== 'string') return 'Profile photo is invalid';
  if (value.startsWith('https://')) return value.length <= 2048 ? null : 'Profile photo URL is too long';
  const m = DATA_URL_RE.exec(value);
  if (!m) return 'Profile photo must be a JPEG, PNG or WebP image';
  const bytes = Math.floor((m[2].length * 3) / 4);
  if (bytes > MAX_PHOTO_BYTES) return 'Profile photo must be 5 MB or smaller';
  return null;
};

/**
 * PUT /auth/profile
 * Updates name, email, phone and photo. Role and verification state cannot be changed here.
 */
export const updateProfile = async (req, res) => {
  try {
    const { fullName, email, phoneNumber, profilePhoto } = req.body;
    const user = await User.findById(req.user._id);

    if (fullName !== undefined) {
      if (typeof fullName !== 'string' || !fullName.trim() || fullName.trim().length > 120) {
        return badRequest(res, 'Full name is invalid');
      }
      user.fullName = fullName.trim();
    }

    if (email) {
      const e = normalizeEmail(email);
      if (!EMAIL_RE.test(e)) return badRequest(res, 'Please enter a valid email address');
      if (await User.exists({ email: e, _id: { $ne: user._id } })) {
        return badRequest(res, 'Email is already registered to another account');
      }
      user.email = e;
    }

    if (phoneNumber) {
      const normalizedPhone = normalizePhone(phoneNumber);
      if (!PHONE_RE.test(normalizedPhone)) {
        return badRequest(res, 'Please enter a valid Ethiopian phone number (+251XXXXXXXXX)');
      }
      if (normalizedPhone !== user.phoneNumber) {
        if (await User.exists({ phoneNumber: normalizedPhone, _id: { $ne: user._id } })) {
          return badRequest(res, 'Phone number is already registered to another account');
        }
        user.phoneNumber = normalizedPhone;
      }
    }

    if (profilePhoto) {
      const photoError = validateProfilePhoto(profilePhoto);
      if (photoError) return badRequest(res, photoError);
      user.profilePhoto = profilePhoto;
    }

    await user.save();

    res.status(200).json({
      success: true,
      message: 'Profile updated successfully',
      user: user.toAuthJSON(),
    });
  } catch (error) {
    return serverError(res, error, 'Failed to update profile', 'updateProfile');
  }
};
