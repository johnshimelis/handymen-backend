import passport from 'passport';
import { generateToken } from '../utils/generateToken.js';
import { getConfig } from '../config/env.js';

const DEFAULT_WEB_ORIGINS = ['https://agelgay.com', 'https://www.agelgay.com', 'http://localhost:8080', 'http://localhost:5173'];
const DEFAULT_MOBILE_BASES = ['agelgay://auth'];

/**
 * Resolve the `state` parameter to a redirect base that is EXACTLY one of the
 * allowed web origins or mobile deep-link bases. The previous prefix check
 * (`state.startsWith(origin)`) accepted e.g. `https://agelgay.com.attacker.example`,
 * which would have delivered the user's JWT to an attacker-controlled host.
 */
export const resolveRedirectBase = (state, config = getConfig()) => {
  const fallback = config.frontendUrl || 'http://localhost:8080';
  if (!state || typeof state !== 'string') return fallback;

  const webOrigins = new Set([...DEFAULT_WEB_ORIGINS, config.frontendUrl, ...config.corsOrigins].filter(Boolean));
  const mobileBases = new Set([...DEFAULT_MOBILE_BASES, ...config.mobileAllowedRedirects]);

  const trimmed = state.replace(/\/+$/, '');
  if (mobileBases.has(trimmed)) return trimmed;

  try {
    const url = new URL(trimmed);
    if (webOrigins.has(url.origin) && (url.pathname === '/' || url.pathname === '')) {
      return url.origin;
    }
  } catch {
    // fall through
  }
  console.warn('Google OAuth: rejected redirect state');
  return fallback;
};

export const googleAuth = (req, res, next) => {
  passport.authenticate('google', {
    scope: ['profile', 'email'],
    state: typeof req.query.state === 'string' ? req.query.state : undefined,
    callbackURL: process.env.GOOGLE_CALLBACK_URL,
    session: false,
  })(req, res, next);
};

export const googleCallback = (req, res, next) => {
  passport.authenticate('google', { session: false }, (err, user) => {
    const baseUrl = resolveRedirectBase(req.query.state);
    const isMobileDeepLink = baseUrl.startsWith('agelgay://');
    const loginPath = isMobileDeepLink ? '/auth/login' : '/login';

    if (err) {
      console.error('Google OAuth Error:', err);
      return res.redirect(`${baseUrl}${loginPath}?error=auth_failed`);
    }

    if (!user) {
      return res.redirect(`${baseUrl}${loginPath}?error=user_not_found`);
    }

    if (user.isBlocked || user.isActive === false) {
      return res.redirect(`${baseUrl}${loginPath}?error=account_blocked`);
    }

    try {
      const token = generateToken(user._id);
      const isNewUser = !user.phoneNumber;
      // The token travels in the URL because the existing web and mobile clients
      // read it from /auth/callback. Exchanging a one-time code instead is tracked
      // in the security roadmap.
      res.redirect(`${baseUrl}/auth/callback?token=${encodeURIComponent(token)}&newUser=${isNewUser}`);
    } catch (tokenError) {
      console.error('Token generation error:', tokenError);
      return res.redirect(`${baseUrl}${loginPath}?error=token_error`);
    }
  })(req, res, next);
};
