// Helpers for tests that need real app_user rows. Everything happens inside ONE transaction that is rolled back,
// so nothing is left in the dev database (the app role cannot DELETE rows afterwards).
// No real emails or secrets here: addresses end in .example.test, passwords and keys are made up per run.
import crypto from 'node:crypto';
import express from 'express';
import session from 'express-session';
import { generateSync } from 'otplib';
import '../src/config.js';
import { getPool } from '../src/db.js';
import { requireLogin, sessionMiddleware } from '../src/auth/index.js';
import { createAuthRouter } from '../src/auth/routes.js';
import { encryptSecret } from '../src/auth/crypto.js';
import { newSecret } from '../src/auth/totp.js';
import { replaceBackupCodes } from '../src/auth/backupCodes.js';
import { describeError } from '../src/errors.js';

// The real auth routes with an in-memory session store, the rolled-back database client and a fake clock ({ t: ms }).
// Also has GET /api/secret, a page that only logged-in people can open.
export function buildAuthApp({ ctx, key, clock }) {
  const server = express();
  server.use(express.json());
  server.use(
    sessionMiddleware(
      { isProduction: false, sessionSecret: 'test-secret-test-secret-test-secret-123' },
      { store: new session.MemoryStore() },
    ),
  );
  server.use(async (req, res, next) => {
    try {
      req.db = ctx.client;
      await ctx.client.query('SAVEPOINT request_start');
      next();
    } catch (err) {
      next(err);
    }
  });
  server.use('/api/auth', createAuthRouter({ totpEncKey: key, now: () => clock.t }));
  server.get('/api/secret', requireLogin, (req, res) => res.json({ ok: true, who: req.user.email }));
  // eslint-disable-next-line no-unused-vars
  server.use(async (err, req, res, next) => {
    await ctx.client.query('ROLLBACK TO SAVEPOINT request_start').catch(() => {});
    const { status, message } = describeError(err);
    res.status(status).json({ error: message });
  });
  return server;
}

// The current 6-digit code for a secret, on the fake clock (optionally shifted by some milliseconds).
export function codeAt(secret, clock, shiftMs = 0) {
  return generateSync({ secret, epoch: Math.floor((clock.t + shiftMs) / 1000) });
}

// A user who already has two-step login switched on, with a made-up secret and a fresh set of backup codes.
export async function makeTwoStepUserFor(ctx, key, options = {}) {
  const user = await insertTestUser(ctx.client, options);
  const secret = newSecret();
  await ctx.client.query(
    'UPDATE app_user SET totp_secret_enc = $2, totp_enabled = true, totp_enabled_at = now() WHERE user_id = $1',
    [user.user_id, encryptSecret(secret, key, user.user_id)],
  );
  const backupCodes = await replaceBackupCodes(ctx.client, user.user_id);
  return { ...user, secret, backupCodes };
}

export async function startRolledBackDb() {
  const client = await getPool().connect();
  await client.query('BEGIN');
  return {
    client,
    async stop() {
      await client.query('ROLLBACK');
      client.release();
    },
  };
}

// A random throw-away encryption key (the real TOTP_ENC_KEY from .env is never used in tests).
export function testKey() {
  return crypto.randomBytes(32);
}

export function fakeEmail(label = 'user') {
  return `${label}-${crypto.randomUUID().slice(0, 8)}@example.test`;
}

export async function insertTestUser(db, { role = 'staff', isActive = true, label, passwordHash = 'not-a-real-hash' } = {}) {
  const { rows } = await db.query(
    `INSERT INTO app_user (email, display_name, password_hash, role, is_active)
     VALUES ($1, $2, $3, $4, $5) RETURNING user_id, email`,
    [fakeEmail(label || role), `Test ${role}`, passwordHash, role, isActive],
  );
  return rows[0];
}
