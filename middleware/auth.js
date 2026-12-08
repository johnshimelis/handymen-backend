import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import { hasPermission } from '../config/permissions.js';

/**
 * Authentication Middleware
 * Verifies the Bearer JWT and attaches the (active, unblocked) user to req.user.
 */
export const authenticate = async (req, res, next) => {
  try {
    const header = req.headers.authorization || '';
    const [scheme, token] = header.split(' ');

    if (scheme !== 'Bearer' || !token) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required. Please login.',
      });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });

    const user = await User.findById(decoded.userId).select('-otp -pendingRegistration');

    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'User not found. Please login again.',
      });
    }

    if (!user.isActive) {
      return res.status(403).json({
        success: false,
        message: 'Account is inactive. Please contact support.',
      });
    }

    if (user.isBlocked) {
      return res.status(403).json({
        success: false,
        message: 'Account is blocked. Please contact support.',
      });
    }

    req.user = user;
    next();
  } catch (error) {
    if (error.name === 'JsonWebTokenError') {
      return res.status(401).json({ success: false, message: 'Invalid token. Please login again.' });
    }
    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({ success: false, message: 'Token expired. Please login again.' });
    }
    console.error('Authentication error:', error);
    res.status(500).json({ success: false, message: 'Authentication error' });
  }
};

/**
 * Attach req.user when a valid Bearer token is present; otherwise continue as a
 * guest. Used by public endpoints that behave the same for guests and users.
 */
export const optionalAuthenticate = async (req, _res, next) => {
  const [scheme, token] = (req.headers.authorization || '').split(' ');
  if (scheme !== 'Bearer' || !token) return next();
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
    const user = await User.findById(decoded.userId).select('-otp -pendingRegistration');
    if (user && user.isActive && !user.isBlocked) req.user = user;
  } catch {
    // An expired or invalid token on a public endpoint is treated as a guest.
  }
  return next();
};

/**
 * Role-based Authorization Middleware
 * Checks if user has one of the required base roles (customer | handyman | admin).
 */
export const authorize = (...roles) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ success: false, message: 'Authentication required' });
    }

    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Access denied. Insufficient permissions.' });
    }

    next();
  };
};

/**
 * Fine-grained admin permission check. Must run after authenticate + authorize('admin').
 * Enforced server-side for every admin endpoint; hiding UI is never the control.
 */
export const requirePermission = (permission) => (req, res, next) => {
  if (!hasPermission(req.user, permission)) {
    return res.status(403).json({
      success: false,
      message: 'Your admin role does not allow this action.',
      requiredPermission: permission,
    });
  }
  next();
};
