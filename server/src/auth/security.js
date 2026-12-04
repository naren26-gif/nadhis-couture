// What a logged-in person can do about their own security: change password, make new backup codes, see their status.
import { getDb, inTransaction, query } from '../db.js';
import { UserError } from '../errors.js';
import { checkPassword, hashPassword, MIN_PASSWORD_LENGTH } from './passwords.js';
import { countBackupCodesLeft, replaceBackupCodes } from './backupCodes.js';
import { recordAudit } from './audit.js';
import { endSessions } from './sessions.js';

const MAX_PASSWORD_BYTES = 72; // the password scrambler (bcrypt) only reads the first 72 bytes, so longer ones would be silently cut

async function passwordRow(db, userId) {
  const { rows } = await query('SELECT password_hash FROM app_user WHERE user_id = $1 AND is_active', [userId], db);
  if (!rows[0]) throw new UserError('Please log in again.', 401);
  return rows[0];
}

async function requireCurrentPassword(db, userId, password) {
  const row = await passwordRow(db, userId);
  if (!(await checkPassword(String(password), row.password_hash))) {
    throw new UserError('Your current password is not right.', 400);
  }
  return row;
}

export async function securityStatus(req) {
  const db = getDb(req);
  const { rows } = await query('SELECT totp_enabled_at FROM app_user WHERE user_id = $1', [req.user.id], db);
  return { twoStepSince: rows[0]?.totp_enabled_at ?? null, backupCodesLeft: await countBackupCodesLeft(db, req.user.id) };
}

export async function changePassword(req, currentPassword, newPassword) {
  if (newPassword.length < MIN_PASSWORD_LENGTH) {
    throw new UserError(`Your new password must be at least ${MIN_PASSWORD_LENGTH} characters long.`, 400);
  }
  if (Buffer.byteLength(newPassword, 'utf8') > MAX_PASSWORD_BYTES) {
    throw new UserError('Your new password is too long. Please use at most 72 characters.', 400);
  }
  const userId = req.user.id;
  const newHash = await hashPassword(newPassword);
  await inTransaction(req, async (db) => {
    const row = await requireCurrentPassword(db, userId, currentPassword);
    if (await checkPassword(newPassword, row.password_hash)) {
      throw new UserError('Your new password must be different from your current one.', 400);
    }
    await query('UPDATE app_user SET password_hash = $2 WHERE user_id = $1', [userId, newHash], db);
    // log this person out everywhere else (other phones/computers, and logins started but not finished); this session stays
    await endSessions(db, userId, { exceptSid: req.sessionID });
    await recordAudit(db, userId, userId, 'password_changed');
  });
}

// New set of 8 codes (the old ones stop working). Needs the password again, since codes are as good as a second factor.
export async function regenerateBackupCodes(req, password) {
  const userId = req.user.id;
  return inTransaction(req, async (db) => {
    await requireCurrentPassword(db, userId, password);
    const codes = await replaceBackupCodes(db, userId);
    await recordAudit(db, userId, userId, 'backup_codes_regenerated');
    return codes;
  });
}
