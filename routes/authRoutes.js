import express from 'express';
import {
  sendOTP,
  verifyOTP,
  loginWithPassword,
  changePassword,
  getProfile,
  updateProfile,
} from '../controllers/authController.js';
import { googleAuth, googleCallback } from '../controllers/googleAuthController.js';
import { authenticate } from '../middleware/auth.js';
import { authLimiter } from '../middleware/security.js';

const router = express.Router();
const limitAuth = authLimiter();

// Public routes (strictly rate limited)
router.post('/send-otp', limitAuth, sendOTP);
router.post('/signup', limitAuth, sendOTP); // Signup = send-otp with pending registration details
router.post('/verify-otp', limitAuth, verifyOTP);
router.post('/login', limitAuth, loginWithPassword);

// Google OAuth routes
router.get('/google', googleAuth);
router.get('/google/callback', googleCallback);

// Protected routes
router.get('/profile', authenticate, getProfile);
router.put('/profile', authenticate, updateProfile);
router.put('/password', authenticate, limitAuth, changePassword);

export default router;
