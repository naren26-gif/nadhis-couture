// The Security page's API: status, change password (logs out other sessions), new backup codes. All rolled back.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { closePool } from '../src/db.js';
import { hashPassword } from '../src/auth/passwords.js';
import {
  buildAuthApp, codeAt, makeTwoStepUserFor, startRolledBackDb, testKey,
} from './authHelpers.js';

const PASSWORD = 'a-long-test-password-1'; // made up, only for these tests
const NEW_PASSWORD = 'another-long-test-password-2';
const START = 1_800_000_000_000;

let ctx;
let key;
let passwordHash;
let clock;
let app;

const makeUser = (options = {}) => makeTwoStepUserFor(ctx, key, { passwordHash, ...options });

// Logs a two-step user all the way in. Each new login needs a code from a newer 30-second step.
async function loggedInAgent(user) {
  const agent = request.agent(app);
  await agent.post('/api/auth/login').send({ email: user.email, password: PASSWORD });
  clock.t += 30_000;
  const res = await agent.post('/api/auth/verify-2fa').send({ code: codeAt(user.secret, clock) });
  expect(res.status).toBe(200);
  return { agent, res };
}

// The session id inside the cookie (cookie value looks like s%3A<id>.<signature>)
function sessionIdFrom(res) {
  const cookie = res.headers['set-cookie'].find((c) => c.startsWith('nc.sid='));
  const value = decodeURIComponent(cookie.split(';')[0].slice('nc.sid='.length));
  return value.slice(2, value.lastIndexOf('.'));
}

async function addStoredSession(sid, userId) {
  await ctx.client.query(
    `INSERT INTO app_session (sid, sess, expire) VALUES ($1, $2::json, now() + interval '1 day')`,
    [sid, JSON.stringify({ userId })],
  );
}

async function addStoredPendingSession(sid, userId, stage) {
  await ctx.client.query(
    `INSERT INTO app_session (sid, sess, expire) VALUES ($1, $2::json, now() + interval '1 day')`,
    [sid, JSON.stringify({ pending: { userId, stage, at: Date.now() } })],
  );
}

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
  app = buildAuthApp({ ctx, key, clock });
});

describe('closed to people who are not logged in', () => {
  it('refuses all three security calls', async () => {
    expect((await request(app).get('/api/auth/security')).status).toBe(401);
    expect((await request(app).post('/api/auth/password').send({})).status).toBe(401);
    expect((await request(app).post('/api/auth/backup-codes').send({})).status).toBe(401);
  });

  it('refuses someone who has only passed the password step', async () => {
    const user = await makeUser();
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({ email: user.email, password: PASSWORD });
    expect((await agent.get('/api/auth/security')).status).toBe(401);
    expect((await agent.post('/api/auth/password').send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD })).status).toBe(401);
  });
});

describe('status', () => {
  it('shows when two-step was switched on and how many backup codes are left', async () => {
    const user = await makeUser();
    const { agent } = await loggedInAgent(user);
    const res = await agent.get('/api/auth/security');
    expect(res.status).toBe(200);
    expect(res.body.backupCodesLeft).toBe(8);
    expect(res.body.twoStepSince).toBeTruthy();
  });
});

describe('change password', () => {
  it('needs the right current password', async () => {
    const user = await makeUser();
    const { agent } = await loggedInAgent(user);
    const res = await agent.post('/api/auth/password').send({ currentPassword: 'not-my-password-1', newPassword: NEW_PASSWORD });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Your current password is not right.');
  });

  it('refuses a new password that is too short, too long, or the same', async () => {
    const user = await makeUser();
    const { agent } = await loggedInAgent(user);
    const short = await agent.post('/api/auth/password').send({ currentPassword: PASSWORD, newPassword: 'short-1' });
    expect(short.body.error).toBe('Your new password must be at least 10 characters long.');
    const long = await agent.post('/api/auth/password').send({ currentPassword: PASSWORD, newPassword: 'x'.repeat(73) });
    expect(long.body.error).toBe('Your new password is too long. Please use at most 72 characters.');
    const same = await agent.post('/api/auth/password').send({ currentPassword: PASSWORD, newPassword: PASSWORD });
    expect(same.body.error).toBe('Your new password must be different from your current one.');
    // nothing changed
    const again = await request(app).post('/api/auth/login').send({ email: user.email, password: PASSWORD });
    expect(again.status).toBe(200);
  });

  it('changes it: the new password works, the old one does not, and the change is on record', async () => {
    const user = await makeUser();
    const { agent } = await loggedInAgent(user);
    const res = await agent.post('/api/auth/password').send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
    expect(res.status).toBe(200);
    expect((await agent.get('/api/secret')).status).toBe(200); // this session stays logged in

    expect((await request(app).post('/api/auth/login').send({ email: user.email, password: PASSWORD })).status).toBe(401);
    expect((await request(app).post('/api/auth/login').send({ email: user.email, password: NEW_PASSWORD })).status).toBe(200);

    const { rows } = await ctx.client.query(
      'SELECT action, actor_user_id, target_user_id, detail FROM app_user_audit WHERE target_user_id = $1', [user.user_id]);
    expect(rows).toEqual([{ action: 'password_changed', actor_user_id: user.user_id, target_user_id: user.user_id, detail: {} }]);
  });

  it('logs the person out of their other sessions (also logins started but not finished), keeps this one, and leaves other people alone', async () => {
    const user = await makeUser();
    const someoneElse = await makeUser();
    const { agent, res } = await loggedInAgent(user);
    const thisSid = sessionIdFrom(res);
    await addStoredSession(thisSid, user.user_id);
    await addStoredSession('other-phone-session', user.user_id);
    await addStoredSession('other-computer-session', user.user_id);
    // a login started with the OLD password that has not given its code yet (code stage, and set-up stage)
    await addStoredPendingSession('half-done-code-stage', user.user_id, 'verify');
    await addStoredPendingSession('half-done-setup-stage', user.user_id, 'setup');
    await addStoredSession('someone-elses-session', someoneElse.user_id);
    await addStoredPendingSession('someone-elses-half-done-login', someoneElse.user_id, 'verify');

    expect((await agent.post('/api/auth/password').send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD })).status).toBe(200);

    const { rows } = await ctx.client.query(
      `SELECT sid FROM app_session
        WHERE sid IN ($1, 'other-phone-session', 'other-computer-session', 'half-done-code-stage', 'half-done-setup-stage',
                      'someone-elses-session', 'someone-elses-half-done-login')`,
      [thisSid],
    );
    expect(rows.map((r) => r.sid).sort()).toEqual([thisSid, 'someone-elses-half-done-login', 'someone-elses-session'].sort());
  });

  it('allows only 5 wrong current passwords per 15 minutes', async () => {
    const user = await makeUser();
    const { agent } = await loggedInAgent(user);
    for (let i = 0; i < 5; i += 1) {
      expect((await agent.post('/api/auth/password').send({ currentPassword: 'not-my-password-1', newPassword: NEW_PASSWORD })).status).toBe(400);
    }
    const res = await agent.post('/api/auth/password').send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
    expect(res.status).toBe(429);
    expect(res.body.error).toBe('Too many wrong passwords. Please wait 15 minutes and try again.');
  });
});

describe('new backup codes', () => {
  it('need the password', async () => {
    const user = await makeUser();
    const { agent } = await loggedInAgent(user);
    const res = await agent.post('/api/auth/backup-codes').send({ password: 'not-my-password-1' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Your current password is not right.');
    expect((await agent.post('/api/auth/backup-codes').send({})).body.error).toBe('Please enter your password.');
  });

  it('make 8 new codes, retire the old ones, and are recorded without the codes themselves', async () => {
    const user = await makeUser();
    const { agent } = await loggedInAgent(user);
    const res = await agent.post('/api/auth/backup-codes').send({ password: PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.backupCodes).toHaveLength(8);
    expect(res.body.backupCodes.some((c) => user.backupCodes.includes(c))).toBe(false);

    // old code refused, new code accepted, at the next login
    const old = request.agent(app);
    await old.post('/api/auth/login').send({ email: user.email, password: PASSWORD });
    expect((await old.post('/api/auth/verify-2fa').send({ code: user.backupCodes[0] })).status).toBe(401);
    expect((await old.post('/api/auth/verify-2fa').send({ code: res.body.backupCodes[0] })).status).toBe(200);

    const { rows } = await ctx.client.query(
      'SELECT action, detail FROM app_user_audit WHERE target_user_id = $1', [user.user_id]);
    expect(rows).toEqual([{ action: 'backup_codes_regenerated', detail: {} }]);
    const status = await agent.get('/api/auth/security');
    expect(status.body.backupCodesLeft).toBe(7); // 8 new, 1 just used
  });
});
