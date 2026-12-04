// Owner-only user management: list, create, activate/deactivate, reset someone's two-step login.
// Every change is one all-or-nothing database action and is recorded in the audit log (who, whom, what, when).
import { getDb, inTransaction, query } from '../db.js';
import { UserError } from '../errors.js';
import { hashPassword, MIN_PASSWORD_LENGTH } from './passwords.js';
import { revokeAllBackupCodes } from './backupCodes.js';
import { recordAudit } from './audit.js';

const MAX_PASSWORD_BYTES = 72;

const NOT_FOUND = () => new UserError('That user was not found.', 404);

export async function listUsers(req) {
  const db = getDb(req);
  const users = await query(
    `SELECT user_id, email, display_name, role, is_active, totp_enabled, last_login_at, created_at
       FROM app_user
      ORDER BY is_active DESC, role, lower(display_name)`,
    [],
    db,
  );
  const activity = await query(
    `SELECT a.audit_id, a.action, a.detail, a.created_at,
            actor.display_name AS actor_name, target.display_name AS target_name
       FROM app_user_audit a
       JOIN app_user actor  ON actor.user_id  = a.actor_user_id
       JOIN app_user target ON target.user_id = a.target_user_id
      ORDER BY a.audit_id DESC
      LIMIT 25`,
    [],
    db,
  );
  return {
    users: users.rows.map((u) => ({
      id: u.user_id,
      email: u.email,
      name: u.display_name,
      role: u.role,
      isActive: u.is_active,
      twoStepOn: u.totp_enabled,
      lastLoginAt: u.last_login_at,
      createdAt: u.created_at,
    })),
    activity: activity.rows.map((a) => ({
      id: String(a.audit_id),
      action: a.action,
      detail: a.detail,
      at: a.created_at,
      actorName: a.actor_name,
      targetName: a.target_name,
    })),
  };
}

// The new person gets a temporary password from the owner. They are made to set up two-step login at their first login.
export async function createUser(req, { name, email, role, password }) {
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new UserError(`The password must be at least ${MIN_PASSWORD_LENGTH} characters long.`, 400);
  }
  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) {
    throw new UserError('The password is too long. Please use at most 72 characters.', 400);
  }
  const passwordHash = await hashPassword(password);
  const cleanEmail = email.trim().toLowerCase();
  return inTransaction(req, async (db) => {
    const taken = await query('SELECT 1 FROM app_user WHERE email = $1', [cleanEmail], db);
    if (taken.rowCount > 0) throw new UserError('That email already has a login.', 400);
    const { rows } = await query(
      `INSERT INTO app_user (email, display_name, password_hash, role)
       VALUES ($1, $2, $3, $4) RETURNING user_id`,
      [cleanEmail, name.trim(), passwordHash, role],
      db,
    );
    await recordAudit(db, req.user.id, rows[0].user_id, 'user_created', { role });
    return { id: rows[0].user_id };
  });
}

// Ends every login of this person (the pending half-done ones too), so a change takes effect at once.
async function endAllSessions(db, userId) {
  await query(`DELETE FROM app_session WHERE sess->>'userId' = $1 OR sess->'pending'->>'userId' = $1`, [userId], db);
}

// Switch a login on or off. Rules (checked while the owners' rows are locked, so two owners cannot both
// deactivate each other at the same moment):
//   - you cannot deactivate yourself
//   - the last active owner cannot be deactivated
//   - only an active owner can do this at all
export async function setUserActive(req, targetId, active) {
  const actorId = req.user.id;
  return inTransaction(req, async (db) => {
    const { rows } = await query(
      `SELECT user_id, role, is_active FROM app_user
        WHERE user_id = $1 OR (role = 'owner' AND is_active)
        ORDER BY user_id
          FOR UPDATE`,
      [targetId],
      db,
    );
    const target = rows.find((r) => r.user_id === targetId);
    if (!target) throw NOT_FOUND();
    const activeOwners = rows.filter((r) => r.role === 'owner' && r.is_active);

    if (!active) {
      if (targetId === actorId) throw new UserError('You cannot deactivate your own login.', 400);
      if (target.role === 'owner' && target.is_active && activeOwners.every((r) => r.user_id === targetId)) {
        throw new UserError('There must always be at least one active owner, so this owner cannot be deactivated.', 400);
      }
    }
    if (!activeOwners.some((r) => r.user_id === actorId)) throw new UserError('Only an active owner can do that.', 403);
    if (target.is_active === active) return { changed: false }; // already like that

    await query('UPDATE app_user SET is_active = $2 WHERE user_id = $1', [targetId, active], db);
    if (!active) await endAllSessions(db, targetId);
    await recordAudit(db, actorId, targetId, active ? 'user_activated' : 'user_deactivated');
    return { changed: true };
  });
}

// For someone who lost their phone AND their backup codes: wipes their two-step login so they set it up again at
// their next login. Their current sessions end at once. (Your own two-step login is managed on the Security page.)
export async function resetTwoStep(req, targetId) {
  const actorId = req.user.id;
  if (targetId === actorId) throw new UserError('You cannot reset your own two-step login here. Use the Security page.', 400);
  return inTransaction(req, async (db) => {
    const { rows } = await query('SELECT totp_enabled FROM app_user WHERE user_id = $1 FOR UPDATE', [targetId], db);
    if (!rows[0]) throw NOT_FOUND();
    if (!rows[0].totp_enabled) throw new UserError('That person has not set up two-step login yet, so there is nothing to reset.', 400);
    await query(
      `UPDATE app_user SET totp_enabled = false, totp_secret_enc = NULL, totp_enabled_at = NULL, totp_last_step = NULL
        WHERE user_id = $1`,
      [targetId],
      db,
    );
    await revokeAllBackupCodes(db, targetId);
    await endAllSessions(db, targetId);
    await recordAudit(db, actorId, targetId, 'two_step_reset');
    return { ok: true };
  });
}
