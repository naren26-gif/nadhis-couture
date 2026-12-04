// One-time backup codes, for when the phone is lost. 8 per user, shown ONCE, stored only as bcrypt hashes.
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { query } from '../db.js';

export const BACKUP_CODE_COUNT = 8;
const CODE_LENGTH = 10;
// no 0/O, 1/I/L: easy to misread when typed from paper
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
// These codes are long random strings, so a cheaper bcrypt cost is safe and keeps checking 8 of them quick.
const ROUNDS = 10;

// Typed codes may have spaces, dashes or lower case.
export function normalizeBackupCode(input) {
  return String(input).toUpperCase().replace(/[\s-]/g, '');
}

export function looksLikeBackupCode(input) {
  const code = normalizeBackupCode(input);
  return code.length === CODE_LENGTH && [...code].every((c) => ALPHABET.includes(c));
}

export function generateBackupCodes(count = BACKUP_CODE_COUNT) {
  return Array.from({ length: count }, () => {
    const raw = Array.from({ length: CODE_LENGTH }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
    return `${raw.slice(0, 5)}-${raw.slice(5)}`; // shown as XXXXX-XXXXX
  });
}

// Throw away any earlier set and store a fresh one. Returns the plain codes: the ONLY time they exist in readable form.
export async function replaceBackupCodes(db, userId) {
  await query(
    `UPDATE app_user_backup_code SET revoked_at = now()
      WHERE user_id = $1 AND used_at IS NULL AND revoked_at IS NULL`,
    [userId],
    db,
  );
  const codes = generateBackupCodes();
  for (const code of codes) {
    const hash = await bcrypt.hash(normalizeBackupCode(code), ROUNDS);
    await query('INSERT INTO app_user_backup_code (user_id, code_hash) VALUES ($1, $2)', [userId, hash], db);
  }
  return codes;
}

// True if `input` is one of the user's unused codes; the code is then marked used (so it works only once).
export async function consumeBackupCode(db, userId, input) {
  if (!looksLikeBackupCode(input)) return false;
  const code = normalizeBackupCode(input);
  const { rows } = await query(
    `SELECT code_id, code_hash FROM app_user_backup_code
      WHERE user_id = $1 AND used_at IS NULL AND revoked_at IS NULL`,
    [userId],
    db,
  );
  for (const row of rows) {
    if (await bcrypt.compare(code, row.code_hash)) {
      // the "used_at IS NULL" check makes this safe if two requests try the same code at once
      const { rowCount } = await query(
        `UPDATE app_user_backup_code SET used_at = now()
          WHERE code_id = $1 AND used_at IS NULL AND revoked_at IS NULL`,
        [row.code_id],
        db,
      );
      return rowCount === 1;
    }
  }
  return false;
}

export async function countBackupCodesLeft(db, userId) {
  const { rows } = await query(
    `SELECT count(*)::int AS left FROM app_user_backup_code
      WHERE user_id = $1 AND used_at IS NULL AND revoked_at IS NULL`,
    [userId],
    db,
  );
  return rows[0].left;
}

// Used when an owner resets someone's two-step login: all their codes stop working.
export async function revokeAllBackupCodes(db, userId) {
  await query(
    `UPDATE app_user_backup_code SET revoked_at = now()
      WHERE user_id = $1 AND used_at IS NULL AND revoked_at IS NULL`,
    [userId],
    db,
  );
}
