// The ONLY door to login/authentication. The rest of the app uses just these functions, so moving to
// Amazon Cognito later means rewriting this folder and nothing else.
//   sessionMiddleware(config)  - sets up login cookies
//   startLogin(req, email, password) - step 1: checks the password. Does NOT log anyone in: it only parks the person in a
//                                "pending two-step" state (see twoStep.js for step 2 and the setup screens)
//   completeLogin(req, userId) - the only place that really logs someone in (called once two-step is passed)
//   logout(req)                - ends the session
//   currentUser(req)           - the logged-in user or null
//   requireLogin / requireRole - route guards
import session from 'express-session';
import connectPgSimple from 'connect-pg-simple';
import { getDb, getPool, query } from '../db.js';
import { UserError } from '../errors.js';
import { checkPassword, DUMMY_HASH } from './passwords.js';

const SESSION_HOURS = 12;

// `store` is only for tests (an in-memory store); the real app keeps sessions in the database.
export function sessionMiddleware(config, { store } = {}) {
  const PgStore = connectPgSimple(session);
  return session({
    store: store ?? new PgStore({ pool: getPool(), tableName: 'app_session' }),
    name: 'nc.sid',
    secret: config.sessionSecret,
    resave: false,
    saveUninitialized: false,
    rolling: true, // active people stay logged in; idle ones are logged out after SESSION_HOURS
    cookie: {
      httpOnly: true, // JavaScript in the browser cannot read the cookie
      sameSite: 'lax',
      secure: config.isProduction, // https only when deployed
      maxAge: SESSION_HOURS * 60 * 60 * 1000,
    },
  });
}

export function publicUser(row) {
  return { id: row.user_id, email: row.email, name: row.display_name, role: row.role };
}

// A fresh session id each time someone moves to a new login state (so an old cookie cannot be reused).
function newSessionId(req) {
  return new Promise((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
}

// Step 1 of 2. Returns { stage: 'verify' | 'setup', userId } or null (wrong email/password/inactive).
// The session then holds ONLY a "pending" note: no userId, so requireLogin still refuses every other API.
export async function startLogin(req, email, password, now = Date.now()) {
  const { rows } = await query(
    'SELECT user_id, password_hash, is_active, totp_enabled FROM app_user WHERE email = $1',
    [String(email).trim().toLowerCase()],
    getDb(req),
  );
  const row = rows[0];
  const ok = await checkPassword(String(password), row ? row.password_hash : DUMMY_HASH);
  if (!row || !row.is_active || !ok) return null;

  const stage = row.totp_enabled ? 'verify' : 'setup'; // no two-step yet: must set it up before anything else
  await newSessionId(req);
  req.session.pending = { userId: row.user_id, stage, at: now };
  return { stage, userId: row.user_id };
}

// The ONLY place that really logs someone in. Only twoStep.js calls it, after a good code or a confirmed setup.
export async function completeLogin(req, userId) {
  const db = getDb(req);
  const { rows } = await query(
    `SELECT user_id, email, display_name, role FROM app_user WHERE user_id = $1 AND is_active AND totp_enabled`,
    [userId],
    db,
  );
  if (!rows[0]) throw new UserError('Please log in again.', 401);
  await newSessionId(req);
  req.session.userId = userId;
  await query('UPDATE app_user SET last_login_at = now() WHERE user_id = $1', [userId], db);
  return publicUser(rows[0]);
}

export function logout(req) {
  return new Promise((resolve, reject) => req.session.destroy((err) => (err ? reject(err) : resolve())));
}

// Loads the user for this request (once) and checks they are still active AND still have two-step login switched on
// (so a user whose two-step was reset by an owner is locked out at once, even with a cookie that is still alive).
export async function currentUser(req) {
  if (req.user !== undefined) return req.user;
  req.user = null;
  if (req.session?.userId) {
    const { rows } = await query(
      'SELECT user_id, email, display_name, role FROM app_user WHERE user_id = $1 AND is_active AND totp_enabled',
      [req.session.userId],
      getDb(req),
    );
    if (rows[0]) req.user = publicUser(rows[0]);
  }
  return req.user;
}

export async function requireLogin(req, res, next) {
  try {
    if (!(await currentUser(req))) throw new UserError('Please log in to continue.', 401);
    next();
  } catch (err) {
    next(err);
  }
}

export function requireRole(...roles) {
  return async (req, res, next) => {
    try {
      const user = await currentUser(req);
      if (!user) throw new UserError('Please log in to continue.', 401);
      if (!roles.includes(user.role)) throw new UserError('Only the owner can do that.', 403);
      next();
    } catch (err) {
      next(err);
    }
  };
}
