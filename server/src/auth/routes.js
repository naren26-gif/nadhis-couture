import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { startLogin, logout, currentUser, requireLogin } from './index.js';
import { changePassword, regenerateBackupCodes, securityStatus } from './security.js';
import { confirmSetup, peekPending, requirePending, startSetup, verifySecondStep } from './twoStep.js';
import { UserError } from '../errors.js';

// options.totpEncKey: the 32-byte key that encrypts two-step secrets (from TOTP_ENC_KEY).
// options.now: the clock (milliseconds); tests replace it. Each call makes fresh rate limiters.
export function createAuthRouter({ totpEncKey, now = Date.now } = {}) {
  const authRouter = Router();
  const settings = { totpEncKey, clock: now };

  // 5 wrong passwords per 15 minutes per address (only failed attempts count)
  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many login attempts. Please wait 15 minutes and try again.' },
  });

  // 5 wrong codes per 15 minutes per PERSON (not per address or session), so logging in again does not reset it.
  // It sits after requirePending, so every request that reaches it belongs to a real, waiting login.
  const codeLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => req.pending.userId,
    message: { error: 'Too many wrong codes. Please wait 15 minutes and try again.' },
  });

  const loginSchema = z.object({
    email: z.string({ required_error: 'Please enter your email.' }).min(1, 'Please enter your email.'),
    password: z.string({ required_error: 'Please enter your password.' }).min(1, 'Please enter your password.'),
  });
  const codeSchema = z.object({
    code: z.string({ required_error: 'Please enter your code.' }).min(1, 'Please enter your code.'),
  });

  // Step 1: password. Never logs anyone in; says which second step comes next.
  authRouter.post('/login', loginLimiter, async (req, res, next) => {
    try {
      const { email, password } = loginSchema.parse(req.body);
      const result = await startLogin(req, email, password, now());
      if (!result) throw new UserError('Wrong email or password.', 401);
      res.json({ next: result.stage });
    } catch (err) {
      next(err);
    }
  });

  // Step 2: the 6-digit code or a backup code. Only now is the person logged in.
  authRouter.post('/verify-2fa', requirePending('verify', now), codeLimiter, async (req, res, next) => {
    try {
      const { code } = codeSchema.parse(req.body);
      res.json(await verifySecondStep(req, code, settings));
    } catch (err) {
      next(err);
    }
  });

  // Compulsory set-up for people with no two-step login yet.
  authRouter.post('/setup/start', requirePending('setup', now), async (req, res, next) => {
    try {
      res.json(await startSetup(req, settings));
    } catch (err) {
      next(err);
    }
  });

  authRouter.post('/setup/confirm', requirePending('setup', now), codeLimiter, async (req, res, next) => {
    try {
      const { code } = codeSchema.parse(req.body);
      res.json(await confirmSetup(req, code, settings));
    } catch (err) {
      next(err);
    }
  });

  // ----- the logged-in person's own security (the Security page) -----
  // Asking for the password again must not become a way to guess it from a stolen session:
  // 5 wrong attempts per 15 minutes per person.
  const passwordLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => req.user.id,
    message: { error: 'Too many wrong passwords. Please wait 15 minutes and try again.' },
  });
  const changePasswordSchema = z.object({
    currentPassword: z.string({ required_error: 'Please enter your current password.' }).min(1, 'Please enter your current password.'),
    newPassword: z.string({ required_error: 'Please enter a new password.' }).min(1, 'Please enter a new password.'),
  });
  const confirmPasswordSchema = z.object({
    password: z.string({ required_error: 'Please enter your password.' }).min(1, 'Please enter your password.'),
  });

  authRouter.get('/security', requireLogin, async (req, res, next) => {
    try {
      res.json(await securityStatus(req));
    } catch (err) {
      next(err);
    }
  });

  authRouter.post('/password', requireLogin, passwordLimiter, async (req, res, next) => {
    try {
      const { currentPassword, newPassword } = changePasswordSchema.parse(req.body);
      await changePassword(req, currentPassword, newPassword);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  authRouter.post('/backup-codes', requireLogin, passwordLimiter, async (req, res, next) => {
    try {
      const { password } = confirmPasswordSchema.parse(req.body);
      res.json({ backupCodes: await regenerateBackupCodes(req, password) });
    } catch (err) {
      next(err);
    }
  });

  authRouter.post('/logout', async (req, res, next) => {
    try {
      await logout(req);
      res.clearCookie('nc.sid');
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  // Who am I? Either the logged-in user, or (while a login is half done) which second step is waiting.
  authRouter.get('/me', async (req, res, next) => {
    try {
      const user = await currentUser(req);
      if (user) return res.json({ user });
      const pending = peekPending(req, now());
      res.json(pending ? { user: null, pending } : { user: null });
    } catch (err) {
      next(err);
    }
  });

  return authRouter;
}
