// Owner-only user management, through the real routes. Everything is rolled back at the end.
// All people here are made up (addresses end in .example.test). Real accounts in the dev database are switched
// off INSIDE the test transaction only, so the "last active owner" rule can be tried; the rollback puts them back.
import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { closePool } from '../src/db.js';
import { hashPassword } from '../src/auth/passwords.js';
import { setUserActive } from '../src/auth/users.js';
import { buildAuthApp, logInFully, makeTwoStepUserFor, startRolledBackDb, testKey } from './authHelpers.js';

const PASSWORD = 'a-long-test-password-1'; // made up, only for these tests
const TEMP_PASSWORD = 'a-temporary-password-9';
const START = 1_800_000_000_000;

let ctx;
let key;
let passwordHash;
let clock;
let app;

const makeUser = (role) => makeTwoStepUserFor(ctx, key, { passwordHash, role });
const logIn = (user) => logInFully(app, clock, user, PASSWORD);

async function addStoredSession(sid, sess) {
  await ctx.client.query(
    `INSERT INTO app_session (sid, sess, expire) VALUES ($1, $2::json, now() + interval '1 day')`,
    [sid, JSON.stringify(sess)],
  );
}
const storedSessions = async (sids) =>
  (await ctx.client.query('SELECT sid FROM app_session WHERE sid = ANY($1) ORDER BY sid', [sids])).rows.map((r) => r.sid);

const auditFor = async (targetId) =>
  (await ctx.client.query(
    'SELECT action, actor_user_id, detail FROM app_user_audit WHERE target_user_id = $1 ORDER BY audit_id', [targetId])).rows;

beforeAll(async () => {
  ctx = await startRolledBackDb();
  key = testKey();
  passwordHash = await hashPassword(PASSWORD);
  // inside this test transaction only: real accounts do not take part
  await ctx.client.query(`UPDATE app_user SET is_active = false WHERE email NOT LIKE '%@example.test'`);
});
afterAll(async () => {
  await ctx.stop();
  await closePool();
});
beforeEach(() => {
  clock = { t: START };
  app = buildAuthApp({ ctx, key, clock });
});

describe('who may use it', () => {
  it('is closed to visitors and to staff, and open to owners', async () => {
    expect((await request(app).get('/api/users')).status).toBe(401);
    const staff = await makeUser('staff');
    const staffAgent = await logIn(staff);
    const denied = await staffAgent.get('/api/users');
    expect(denied.status).toBe(403);
    expect(denied.body.error).toBe('Only the owner can do that.');
    expect((await staffAgent.post('/api/users').send({})).status).toBe(403);
    expect((await staffAgent.post(`/api/users/${staff.user_id}/active`).send({ active: false })).status).toBe(403);
    expect((await staffAgent.post(`/api/users/${staff.user_id}/reset-two-step`).send({})).status).toBe(403);

    const owner = await makeUser('owner');
    expect((await (await logIn(owner)).get('/api/users')).status).toBe(200);
  });
});

describe('list', () => {
  it('shows role, active, two-step status and last login (never secrets or hashes)', async () => {
    const owner = await makeUser('owner');
    const staff = await makeUser('staff');
    const off = (await ctx.client.query(
      `INSERT INTO app_user (email, display_name, password_hash, role, is_active)
       VALUES ('off-list@example.test', 'Off Person', 'x', 'staff', false) RETURNING user_id`)).rows[0];
    const agent = await logIn(owner);

    const res = await agent.get('/api/users');
    expect(res.status).toBe(200);
    const byEmail = Object.fromEntries(res.body.users.map((u) => [u.email, u]));
    expect(byEmail[owner.email]).toMatchObject({ role: 'owner', isActive: true, twoStepOn: true });
    expect(byEmail[owner.email].lastLoginAt).toBeTruthy();
    expect(byEmail[staff.email]).toMatchObject({ role: 'staff', isActive: true, twoStepOn: true, lastLoginAt: null });
    expect(byEmail['off-list@example.test']).toMatchObject({ isActive: false, twoStepOn: false });
    expect(off.user_id).toBeTruthy();
    expect(Array.isArray(res.body.activity)).toBe(true);
    const text = JSON.stringify(res.body);
    expect(text).not.toMatch(/password_hash|totp_secret|\$2[aby]\$/);
  });
});

describe('create', () => {
  it('makes a login that must set up two-step at its first login, and records it', async () => {
    const owner = await makeUser('owner');
    const agent = await logIn(owner);
    const res = await agent.post('/api/users').send({ name: '  Newly Added  ', email: '  NEW.Person@Example.test ', role: 'staff', password: TEMP_PASSWORD });
    expect(res.status).toBe(201);

    const { rows } = await ctx.client.query('SELECT * FROM app_user WHERE user_id = $1', [res.body.id]);
    expect(rows[0]).toMatchObject({ email: 'new.person@example.test', display_name: 'Newly Added', role: 'staff', is_active: true, totp_enabled: false });
    expect(rows[0].password_hash).toMatch(/^\$2[aby]\$/);
    expect(rows[0].password_hash).not.toContain(TEMP_PASSWORD);

    const first = await request(app).post('/api/auth/login').send({ email: 'new.person@example.test', password: TEMP_PASSWORD });
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ next: 'setup' });

    const audit = await auditFor(res.body.id);
    expect(audit).toEqual([{ action: 'user_created', actor_user_id: owner.user_id, detail: { role: 'staff' } }]);
    expect(JSON.stringify(audit)).not.toContain(TEMP_PASSWORD);
  });

  it('can make another owner', async () => {
    const agent = await logIn(await makeUser('owner'));
    const res = await agent.post('/api/users').send({ name: 'Second Owner', email: 'second-owner@example.test', role: 'owner', password: TEMP_PASSWORD });
    expect(res.status).toBe(201);
    const { rows } = await ctx.client.query('SELECT role FROM app_user WHERE user_id = $1', [res.body.id]);
    expect(rows[0].role).toBe('owner');
  });

  it('refuses bad input in plain English', async () => {
    const agent = await logIn(await makeUser('owner'));
    const good = { name: 'Some Name', email: 'some.name@example.test', role: 'staff', password: TEMP_PASSWORD };
    const tries = [
      [{ ...good, name: '  ' }, 'Please enter a name.'],
      [{ ...good, email: 'not-an-email' }, 'Please enter a valid email address.'],
      [{ ...good, role: 'admin' }, 'Please choose owner or staff.'],
      [{ ...good, password: 'short-1' }, 'The password must be at least 10 characters long.'],
      [{ ...good, password: 'x'.repeat(73) }, 'The password is too long. Please use at most 72 characters.'],
      [{ ...good, password: undefined }, 'Please enter a password.'],
    ];
    for (const [body, message] of tries) {
      const res = await agent.post('/api/users').send(body);
      expect(res.status, message).toBe(400);
      expect(res.body.error).toBe(message);
    }
    const none = await ctx.client.query(`SELECT 1 FROM app_user WHERE email = 'some.name@example.test'`);
    expect(none.rowCount).toBe(0);
  });

  it('refuses an email that already has a login, whatever its capital letters', async () => {
    const owner = await makeUser('owner');
    const agent = await logIn(owner);
    const res = await agent.post('/api/users').send({ name: 'Copy Cat', email: owner.email.toUpperCase(), role: 'staff', password: TEMP_PASSWORD });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('That email already has a login.');
  });
});

describe('activate / deactivate', () => {
  it('switches a login off at once (their sessions end, they cannot log in) and back on, with a record each time', async () => {
    const owner = await makeUser('owner');
    const staff = await makeUser('staff');
    const other = await makeUser('staff');
    const ownerAgent = await logIn(owner);
    const staffAgent = await logIn(staff);
    expect((await staffAgent.get('/api/secret')).status).toBe(200);
    await addStoredSession('staff-live-session', { userId: staff.user_id });
    await addStoredSession('staff-half-done-login', { pending: { userId: staff.user_id, stage: 'verify' } });
    await addStoredSession('other-persons-session', { userId: other.user_id });

    const off = await ownerAgent.post(`/api/users/${staff.user_id}/active`).send({ active: false });
    expect(off.status).toBe(200);
    expect(off.body).toEqual({ changed: true });
    expect((await staffAgent.get('/api/secret')).status).toBe(401);
    expect((await request(app).post('/api/auth/login').send({ email: staff.email, password: PASSWORD })).body.error).toBe('Wrong email or password.');
    expect(await storedSessions(['staff-live-session', 'staff-half-done-login', 'other-persons-session'])).toEqual(['other-persons-session']);

    const on = await ownerAgent.post(`/api/users/${staff.user_id}/active`).send({ active: true });
    expect(on.body).toEqual({ changed: true });
    expect((await request(app).post('/api/auth/login').send({ email: staff.email, password: PASSWORD })).body).toEqual({ next: 'verify' });

    const again = await ownerAgent.post(`/api/users/${staff.user_id}/active`).send({ active: true });
    expect(again.body).toEqual({ changed: false }); // nothing to do, nothing recorded

    expect((await auditFor(staff.user_id)).map((a) => [a.action, a.actor_user_id])).toEqual([
      ['user_deactivated', owner.user_id],
      ['user_activated', owner.user_id],
    ]);
  });

  it('does not let an owner deactivate their own login', async () => {
    const owner = await makeUser('owner');
    const agent = await logIn(owner);
    const res = await agent.post(`/api/users/${owner.user_id}/active`).send({ active: false });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('You cannot deactivate your own login.');
    expect((await agent.get('/api/secret')).status).toBe(200);
    expect(await auditFor(owner.user_id)).toEqual([]);
  });

  it('lets one owner deactivate another owner', async () => {
    const a = await makeUser('owner');
    const b = await makeUser('owner');
    const aAgent = await logIn(a);
    const bAgent = await logIn(b);
    expect((await aAgent.post(`/api/users/${b.user_id}/active`).send({ active: false })).status).toBe(200);
    expect((await bAgent.get('/api/secret')).status).toBe(401); // and now b cannot do anything
    expect((await aAgent.get('/api/secret')).status).toBe(200);
  });

  it('never deactivates the last active owner, and only an active owner may do it at all', async () => {
    const onlyOwner = await makeUser('owner');
    const staff = await makeUser('staff');
    await ctx.client.query(`UPDATE app_user SET is_active = false WHERE role = 'owner' AND user_id <> $1`, [onlyOwner.user_id]);

    // somebody other than the owner themselves (for example a request that raced with another owner's change)
    const stranger = { user: { id: crypto.randomUUID() }, db: ctx.client };
    await expect(setUserActive(stranger, onlyOwner.user_id, false)).rejects.toThrow(
      'There must always be at least one active owner, so this owner cannot be deactivated.');
    const stillOn = await ctx.client.query('SELECT is_active FROM app_user WHERE user_id = $1', [onlyOwner.user_id]);
    expect(stillOn.rows[0].is_active).toBe(true);

    // a person who is not an active owner can change nothing
    await expect(setUserActive(stranger, staff.user_id, false)).rejects.toThrow('Only an active owner can do that.');
    const staffOn = await ctx.client.query('SELECT is_active FROM app_user WHERE user_id = $1', [staff.user_id]);
    expect(staffOn.rows[0].is_active).toBe(true);
  });

  it('says so when the person does not exist', async () => {
    const agent = await logIn(await makeUser('owner'));
    for (const id of [crypto.randomUUID(), 'not-an-id']) {
      const res = await agent.post(`/api/users/${id}/active`).send({ active: false });
      expect(res.status).toBe(404);
      expect(res.body.error).toBe('That user was not found.');
    }
    expect((await agent.post(`/api/users/${crypto.randomUUID()}/active`).send({})).status).toBe(400);
  });
});

describe('reset two-step login', () => {
  it('wipes the secret and backup codes, ends their sessions, and sends them to set it up again', async () => {
    const owner = await makeUser('owner');
    const staff = await makeUser('staff');
    const ownerAgent = await logIn(owner);
    const staffAgent = await logIn(staff);
    await addStoredSession('staff-session-to-end', { userId: staff.user_id });
    await addStoredSession('owner-session-to-keep', { userId: owner.user_id });

    const res = await ownerAgent.post(`/api/users/${staff.user_id}/reset-two-step`).send({});
    expect(res.status).toBe(200);

    const { rows } = await ctx.client.query(
      'SELECT totp_enabled, totp_secret_enc, totp_enabled_at, totp_last_step, is_active FROM app_user WHERE user_id = $1', [staff.user_id]);
    expect(rows[0]).toEqual({ totp_enabled: false, totp_secret_enc: null, totp_enabled_at: null, totp_last_step: null, is_active: true });
    const codes = await ctx.client.query(
      'SELECT count(*)::int AS usable FROM app_user_backup_code WHERE user_id = $1 AND used_at IS NULL AND revoked_at IS NULL', [staff.user_id]);
    expect(codes.rows[0].usable).toBe(0);
    expect(await storedSessions(['staff-session-to-end', 'owner-session-to-keep'])).toEqual(['owner-session-to-keep']);
    expect((await staffAgent.get('/api/secret')).status).toBe(401);

    // the old backup code no longer works, and the next login goes to the compulsory set-up
    const login = await request(app).post('/api/auth/login').send({ email: staff.email, password: PASSWORD });
    expect(login.body).toEqual({ next: 'setup' });
    expect((await auditFor(staff.user_id)).map((a) => [a.action, a.actor_user_id])).toEqual([['two_step_reset', owner.user_id]]);
    expect((await ownerAgent.get('/api/secret')).status).toBe(200); // the owner is untouched
  });

  it('does not reset your own, or someone who has none, or someone who does not exist', async () => {
    const owner = await makeUser('owner');
    const agent = await logIn(owner);
    const mine = await agent.post(`/api/users/${owner.user_id}/reset-two-step`).send({});
    expect(mine.status).toBe(400);
    expect(mine.body.error).toBe('You cannot reset your own two-step login here. Use the Security page.');

    const fresh = (await ctx.client.query(
      `INSERT INTO app_user (email, display_name, password_hash, role) VALUES ('no-two-step@example.test', 'No Two Step', 'x', 'staff') RETURNING user_id`)).rows[0];
    const none = await agent.post(`/api/users/${fresh.user_id}/reset-two-step`).send({});
    expect(none.status).toBe(400);
    expect(none.body.error).toBe('That person has not set up two-step login yet, so there is nothing to reset.');

    const missing = await agent.post(`/api/users/${crypto.randomUUID()}/reset-two-step`).send({});
    expect(missing.status).toBe(404);
    expect((await auditFor(owner.user_id))).toEqual([]);
  });
});

describe('activity record', () => {
  it('lists who did what to whom, newest first', async () => {
    const owner = await makeUser('owner');
    const agent = await logIn(owner);
    const made = await agent.post('/api/users').send({ name: 'Activity Person', email: 'activity@example.test', role: 'staff', password: TEMP_PASSWORD });
    await agent.post(`/api/users/${made.body.id}/active`).send({ active: false });

    const res = await agent.get('/api/users');
    const mine = res.body.activity.filter((a) => a.targetName === 'Activity Person');
    expect(mine.map((a) => a.action)).toEqual(['user_deactivated', 'user_created']);
    expect(mine[0]).toMatchObject({ actorName: 'Test owner', targetName: 'Activity Person' });
    expect(mine[0].at).toBeTruthy();
    expect(new Date(mine[0].at) >= new Date(mine[1].at)).toBe(true);
  });
});
