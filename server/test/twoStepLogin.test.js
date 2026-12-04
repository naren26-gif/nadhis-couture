// The whole login flow through the real routes: password -> (pending) -> code or backup code -> logged in,
// plus the rate limits, the 5-minute expiry and the compulsory set-up. Nothing is saved: all database work happens
// in one transaction that is rolled back, with an in-memory session store and a fake clock.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import session from 'express-session';
import request from 'supertest';
import { generateSync } from 'otplib';
import { closePool } from '../src/db.js';
import { requireLogin, sessionMiddleware } from '../src/auth/index.js';
import { createAuthRouter } from '../src/auth/routes.js';
import { hashPassword } from '../src/auth/passwords.js';
import { encryptSecret } from '../src/auth/crypto.js';
import { newSecret } from '../src/auth/totp.js';
import { replaceBackupCodes } from '../src/auth/backupCodes.js';
import { describeError } from '../src/errors.js';
import { insertTestUser, startRolledBackDb, testKey } from './authHelpers.js';

const PASSWORD = 'a-long-test-password-1'; // made up, only for these tests
const START = 1_800_000_000_000;
const STEP = 30_000;

let ctx;
let key;
let passwordHash;
let clock;
let app;

function buildApp() {
  const server = express();
  server.use(express.json());
  server.use(sessionMiddleware({ isProduction: false, sessionSecret: 'test-secret-test-secret-test-secret-123' }, { store: new session.MemoryStore() }));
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

const codeAt = (secret, shiftMs = 0) => generateSync({ secret, epoch: Math.floor((clock.t + shiftMs) / 1000) });
const wrongCode = (secret) => String((Number(codeAt(secret)) + 500000) % 1000000).padStart(6, '0');

async function makeUser(options = {}) {
  return insertTestUser(ctx.client, { passwordHash, ...options });
}

// A user who already has two-step login switched on. Returns the user plus their (made-up) secret and backup codes.
async function makeTwoStepUser(options = {}) {
  const user = await makeUser(options);
  const secret = newSecret();
  await ctx.client.query(
    'UPDATE app_user SET totp_secret_enc = $2, totp_enabled = true, totp_enabled_at = now() WHERE user_id = $1',
    [user.user_id, encryptSecret(secret, key, user.user_id)],
  );
  const backupCodes = await replaceBackupCodes(ctx.client, user.user_id);
  return { ...user, secret, backupCodes };
}

async function passwordStep(user, agent = request.agent(app)) {
  const res = await agent.post('/api/auth/login').send({ email: user.email, password: PASSWORD });
  return { agent, res };
}

const sessionCookie = (res) => (res.headers['set-cookie'] || []).find((c) => c.startsWith('nc.sid='));

beforeAll(async () => {
  ctx = await startRolledBackDb();
  key = testKey();
  passwordHash = await hashPassword(PASSWORD);
});
afterAll(async () => {
  await ctx.stop();
  await closePool();
});
beforeEach(() => {
  clock = { t: START };
  app = buildApp(); // fresh app = fresh rate limits
});

describe('step 1: password', () => {
  it('does not log anyone in; it only says a code is needed, and gives away no secrets', async () => {
    const user = await makeTwoStepUser();
    const { agent, res } = await passwordStep(user);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ next: 'verify' });
    expect((await agent.get('/api/secret')).status).toBe(401);
    expect((await agent.get('/api/auth/me')).body).toEqual({ user: null, pending: 'verify' });
    const { rows } = await ctx.client.query('SELECT last_login_at FROM app_user WHERE user_id = $1', [user.user_id]);
    expect(rows[0].last_login_at).toBeNull(); // not logged in yet
  });

  it('refuses a wrong password, an unknown email and an inactive user with the same message', async () => {
    const user = await makeTwoStepUser();
    const inactive = await makeTwoStepUser({ isActive: false });
    const bad = await request(app).post('/api/auth/login').send({ email: user.email, password: 'wrong-password-1' });
    const unknown = await request(app).post('/api/auth/login').send({ email: 'nobody@example.test', password: PASSWORD });
    const off = await request(app).post('/api/auth/login').send({ email: inactive.email, password: PASSWORD });
    for (const res of [bad, unknown, off]) {
      expect(res.status).toBe(401);
      expect(res.body.error).toBe('Wrong email or password.');
    }
  });

  it('keeps every other API closed while the second step is pending', async () => {
    const user = await makeTwoStepUser();
    const { agent } = await passwordStep(user);
    const res = await agent.get('/api/secret');
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Please log in to continue.');
  });
});

describe('step 2: authenticator code', () => {
  it('logs in with the right code, with a new session id, and then the app is open', async () => {
    const user = await makeTwoStepUser();
    const { agent, res: first } = await passwordStep(user);
    const res = await agent.post('/api/auth/verify-2fa').send({ code: codeAt(user.secret) });
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe(user.email);
    expect(sessionCookie(res)).toBeTruthy();
    expect(sessionCookie(res)).not.toBe(sessionCookie(first));
    expect((await agent.get('/api/secret')).body).toEqual({ ok: true, who: user.email });
    expect((await agent.get('/api/auth/me')).body.user.email).toBe(user.email);
    const { rows } = await ctx.client.query('SELECT last_login_at FROM app_user WHERE user_id = $1', [user.user_id]);
    expect(rows[0].last_login_at).not.toBeNull();
  });

  it('accepts one step either side, but not two (phone clocks drift a little)', async () => {
    for (const [shift, status] of [[-STEP, 200], [STEP, 200], [-2 * STEP, 401], [2 * STEP, 401]]) {
      const user = await makeTwoStepUser();
      const { agent } = await passwordStep(user);
      const res = await agent.post('/api/auth/verify-2fa').send({ code: codeAt(user.secret, shift) });
      expect(res.status, `shift ${shift}`).toBe(status);
    }
  });

  it('refuses a wrong code in plain English and stays logged out', async () => {
    const user = await makeTwoStepUser();
    const { agent } = await passwordStep(user);
    const res = await agent.post('/api/auth/verify-2fa').send({ code: wrongCode(user.secret) });
    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/^That code is not right/);
    expect((await agent.get('/api/secret')).status).toBe(401);
  });

  it('asks for a missing code, and refuses when there is no password step first', async () => {
    const user = await makeTwoStepUser();
    const { agent } = await passwordStep(user);
    expect((await agent.post('/api/auth/verify-2fa').send({})).body.error).toBe('Please enter your code.');
    const stranger = await request(app).post('/api/auth/verify-2fa').send({ code: '123456' });
    expect(stranger.status).toBe(401);
  });

  it('lets each code be used only once', async () => {
    const user = await makeTwoStepUser();
    const code = codeAt(user.secret);
    const one = await passwordStep(user);
    expect((await one.agent.post('/api/auth/verify-2fa').send({ code })).status).toBe(200);
    await one.agent.post('/api/auth/logout');

    const two = await passwordStep(user);
    expect((await two.agent.post('/api/auth/verify-2fa').send({ code })).status).toBe(401); // same code again
    clock.t += STEP; // the next 30-second step has a new code
    expect((await two.agent.post('/api/auth/verify-2fa').send({ code: codeAt(user.secret) })).status).toBe(200);
  });
});

describe('backup codes', () => {
  it('work once each, typed any way, and say how many are left', async () => {
    const user = await makeTwoStepUser();
    const first = await passwordStep(user);
    const res = await first.agent.post('/api/auth/verify-2fa').send({ code: user.backupCodes[0] });
    expect(res.status).toBe(200);
    expect(res.body.backupCodesLeft).toBe(7);
    expect((await first.agent.get('/api/secret')).status).toBe(200);

    const second = await passwordStep(user);
    expect((await second.agent.post('/api/auth/verify-2fa').send({ code: user.backupCodes[0] })).status).toBe(401);
    const typed = user.backupCodes[1].toLowerCase().replace('-', ' ');
    const ok = await second.agent.post('/api/auth/verify-2fa').send({ code: typed });
    expect(ok.status).toBe(200);
    expect(ok.body.backupCodesLeft).toBe(6);
  });

  it('refuse a made-up backup code', async () => {
    const user = await makeTwoStepUser();
    const { agent } = await passwordStep(user);
    expect((await agent.post('/api/auth/verify-2fa').send({ code: 'AAAAA-BBBBB' })).status).toBe(401);
  });
});

describe('rate limits', () => {
  it('blocks a person after 5 wrong codes in 15 minutes, even for the right code and a fresh password login', async () => {
    const user = await makeTwoStepUser();
    const other = await makeTwoStepUser();
    const { agent } = await passwordStep(user);
    for (let i = 0; i < 5; i += 1) {
      expect((await agent.post('/api/auth/verify-2fa').send({ code: wrongCode(user.secret) })).status).toBe(401);
    }
    const blocked = await agent.post('/api/auth/verify-2fa').send({ code: codeAt(user.secret) });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toBe('Too many wrong codes. Please wait 15 minutes and try again.');

    // logging in again does not reset the count
    const again = await passwordStep(user);
    expect((await again.agent.post('/api/auth/verify-2fa').send({ code: codeAt(user.secret) })).status).toBe(429);

    // somebody else is not affected
    const fine = await passwordStep(other);
    expect((await fine.agent.post('/api/auth/verify-2fa').send({ code: codeAt(other.secret) })).status).toBe(200);
  });

  it('does not count a correct code against the limit', async () => {
    const user = await makeTwoStepUser();
    for (let i = 0; i < 6; i += 1) {
      const { agent } = await passwordStep(user);
      clock.t += STEP; // a new code each time, so none is a repeat
      expect((await agent.post('/api/auth/verify-2fa').send({ code: codeAt(user.secret) })).status).toBe(200);
    }
  });

  it('limits wrong passwords too (5 per 15 minutes)', async () => {
    const user = await makeTwoStepUser();
    for (let i = 0; i < 5; i += 1) {
      expect((await request(app).post('/api/auth/login').send({ email: user.email, password: 'wrong-password-1' })).status).toBe(401);
    }
    const res = await request(app).post('/api/auth/login').send({ email: user.email, password: PASSWORD });
    expect(res.status).toBe(429);
  });
});

describe('the 5-minute pending window', () => {
  it('still works just inside 5 minutes', async () => {
    const user = await makeTwoStepUser();
    const { agent } = await passwordStep(user);
    clock.t += 5 * 60 * 1000;
    expect((await agent.post('/api/auth/verify-2fa').send({ code: codeAt(user.secret) })).status).toBe(200);
  });

  it('expires after 5 minutes: the person must enter the password again', async () => {
    const user = await makeTwoStepUser();
    const { agent } = await passwordStep(user);
    clock.t += 5 * 60 * 1000 + 1000;
    const res = await agent.post('/api/auth/verify-2fa').send({ code: codeAt(user.secret) });
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Your sign-in took too long. Please log in again.');
    expect((await agent.get('/api/auth/me')).body).toEqual({ user: null });
    expect((await agent.get('/api/secret')).status).toBe(401);
  });
});

describe('compulsory set-up', () => {
  it('sends a user without two-step login to set-up and keeps everything else closed until it is done', async () => {
    const user = await makeUser(); // no two-step yet
    const { agent, res } = await passwordStep(user);
    expect(res.body).toEqual({ next: 'setup' });
    expect((await agent.get('/api/auth/me')).body).toEqual({ user: null, pending: 'setup' });
    expect((await agent.get('/api/secret')).status).toBe(401);
    const skip = await agent.post('/api/auth/verify-2fa').send({ code: '123456' });
    expect(skip.status).toBe(403);
    expect(skip.body.error).toBe('Please set up two-step login first.');

    const start = await agent.post('/api/auth/setup/start').send({});
    expect(start.status).toBe(200);
    expect(start.body.secret).toMatch(/^[A-Z2-7]{16,}$/);
    expect(start.body.uri).toMatch(/^otpauth:\/\/totp\//);
    expect(start.body.qr).toMatch(/^data:image\/png;base64,/);
    expect((await agent.get('/api/secret')).status).toBe(401); // scanning is not enough

    const wrong = await agent.post('/api/auth/setup/confirm').send({ code: wrongCode(start.body.secret) });
    expect(wrong.status).toBe(401);
    expect((await agent.get('/api/secret')).status).toBe(401);

    const done = await agent.post('/api/auth/setup/confirm').send({ code: codeAt(start.body.secret) });
    expect(done.status).toBe(200);
    expect(done.body.user.email).toBe(user.email);
    expect(done.body.backupCodes).toHaveLength(8);
    expect((await agent.get('/api/secret')).status).toBe(200);

    // stored encrypted and switched on, and the action is on record
    const { rows } = await ctx.client.query(
      'SELECT totp_enabled, totp_secret_enc FROM app_user WHERE user_id = $1', [user.user_id]);
    expect(rows[0].totp_enabled).toBe(true);
    expect(rows[0].totp_secret_enc).not.toContain(start.body.secret);
    const audit = await ctx.client.query(
      'SELECT action, actor_user_id, target_user_id FROM app_user_audit WHERE target_user_id = $1', [user.user_id]);
    expect(audit.rows).toEqual([{ action: 'two_step_enabled', actor_user_id: user.user_id, target_user_id: user.user_id }]);

    // from now on the same person is asked for a code, and the set-up code cannot be reused
    await agent.post('/api/auth/logout');
    const next = await passwordStep(user);
    expect(next.res.body).toEqual({ next: 'verify' });
    expect((await next.agent.post('/api/auth/verify-2fa').send({ code: codeAt(start.body.secret) })).status).toBe(401);
    clock.t += STEP;
    expect((await next.agent.post('/api/auth/verify-2fa').send({ code: codeAt(start.body.secret) })).status).toBe(200);
  });

  it('accepts a backup code from the set-up screen at the next login', async () => {
    const user = await makeUser();
    const { agent } = await passwordStep(user);
    const start = await agent.post('/api/auth/setup/start').send({});
    const done = await agent.post('/api/auth/setup/confirm').send({ code: codeAt(start.body.secret) });
    await agent.post('/api/auth/logout');
    const next = await passwordStep(user);
    expect((await next.agent.post('/api/auth/verify-2fa').send({ code: done.body.backupCodes[3] })).status).toBe(200);
  });

  it('will not confirm before the secret was made, and the set-up pages are closed to people who already have two-step', async () => {
    const fresh = await makeUser();
    const { agent } = await passwordStep(fresh);
    const early = await agent.post('/api/auth/setup/confirm').send({ code: '123456' });
    expect(early.status).toBe(400);
    expect(early.body.error).toBe('Please scan the picture with your authenticator app first.');

    const has = await makeTwoStepUser();
    const second = await passwordStep(has);
    const res = await second.agent.post('/api/auth/setup/start').send({});
    expect(res.status).toBe(403);
    const { rows } = await ctx.client.query('SELECT totp_secret_enc FROM app_user WHERE user_id = $1', [has.user_id]);
    expect(rows[0].totp_secret_enc).not.toBeNull(); // the real secret was not replaced
  });

  it('does not work after the 5 minutes are up', async () => {
    const user = await makeUser();
    const { agent } = await passwordStep(user);
    clock.t += 5 * 60 * 1000 + 1000;
    expect((await agent.post('/api/auth/setup/start').send({})).status).toBe(401);
  });
});

describe('an existing session loses access at once when the account changes', () => {
  it('after an owner resets two-step login', async () => {
    const user = await makeTwoStepUser();
    const { agent } = await passwordStep(user);
    await agent.post('/api/auth/verify-2fa').send({ code: codeAt(user.secret) });
    expect((await agent.get('/api/secret')).status).toBe(200);
    await ctx.client.query(
      'UPDATE app_user SET totp_enabled = false, totp_secret_enc = NULL WHERE user_id = $1', [user.user_id]);
    expect((await agent.get('/api/secret')).status).toBe(401);
  });

  it('after the account is deactivated', async () => {
    const user = await makeTwoStepUser();
    const { agent } = await passwordStep(user);
    await agent.post('/api/auth/verify-2fa').send({ code: codeAt(user.secret) });
    await ctx.client.query('UPDATE app_user SET is_active = false WHERE user_id = $1', [user.user_id]);
    expect((await agent.get('/api/secret')).status).toBe(401);
  });

  it('a deactivated account cannot finish a login that was already half done', async () => {
    const user = await makeTwoStepUser();
    const { agent } = await passwordStep(user);
    await ctx.client.query('UPDATE app_user SET is_active = false WHERE user_id = $1', [user.user_id]);
    expect((await agent.post('/api/auth/verify-2fa').send({ code: codeAt(user.secret) })).status).toBe(401);
  });
});
