// Step 2 of login, and the compulsory set-up for people who have no two-step login yet.
//
// After a correct password the session holds only  pending = { userId, stage, at }:
//   stage 'verify' - the person has two-step login: they must give a 6-digit code (or an unused backup code)
//   stage 'setup'  - the person has none yet: they must set it up now (scan QR, confirm one code)
// Nothing else in the app works in this state, because requireLogin looks for session.userId, which is only set by
// completeLogin() once step 2 is done. The pending note expires after 5 minutes.
import { getDb, inTransaction, query } from '../db.js';
import { UserError } from '../errors.js';
import { completeLogin } from './index.js';
import { decryptSecret, encryptSecret } from './crypto.js';
import { checkCode, looksLikeTotpCode, newSecret, qrDataUrl, setupUri, useStep } from './totp.js';
import { consumeBackupCode, countBackupCodesLeft, looksLikeBackupCode, replaceBackupCodes } from './backupCodes.js';
import { recordAudit } from './audit.js';

export const PENDING_MINUTES = 5;
const PENDING_MS = PENDING_MINUTES * 60 * 1000;

const WRONG_CODE = 'That code is not right. Check your authenticator app (or use an unused backup code) and try again.';

function needKey(key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('TOTP_ENC_KEY is not set up.');
  return key;
}

// What /me tells the screens when nobody is logged in yet: 'verify', 'setup' or null.
export function peekPending(req, now = Date.now()) {
  const pending = req.session?.pending;
  if (!pending) return null;
  if (now - pending.at > PENDING_MS) {
    delete req.session.pending;
    return null;
  }
  return pending.stage;
}

// Route guard for the second-step endpoints: there must be a fresh pending note of the right stage.
export function requirePending(stage, clock = Date.now) {
  return (req, res, next) => {
    try {
      const pending = req.session?.pending;
      if (!pending) throw new UserError('Please log in to continue.', 401);
      if (clock() - pending.at > PENDING_MS) {
        delete req.session.pending;
        throw new UserError('Your sign-in took too long. Please log in again.', 401);
      }
      if (pending.stage !== stage) {
        throw new UserError(
          pending.stage === 'setup'
            ? 'Please set up two-step login first.'
            : 'Two-step login is already set up. Please enter your code.',
          403,
        );
      }
      req.pending = pending;
      next();
    } catch (err) {
      next(err);
    }
  };
}

// Stage 'verify': a 6-digit code from the authenticator app, or one of the 8 backup codes.
// Returns { user, backupCodesLeft? } and the session is now really logged in.
export async function verifySecondStep(req, code, { totpEncKey, clock = Date.now }) {
  const db = getDb(req);
  const { userId } = req.pending;
  const { rows } = await query(
    'SELECT totp_secret_enc, totp_last_step FROM app_user WHERE user_id = $1 AND is_active AND totp_enabled',
    [userId],
    db,
  );
  if (!rows[0]) throw new UserError('Please log in again.', 401);

  let ok = false;
  let usedBackup = false;
  if (looksLikeTotpCode(code)) {
    const secret = decryptSecret(rows[0].totp_secret_enc, needKey(totpEncKey), userId);
    const result = checkCode({ secret, code, lastStep: rows[0].totp_last_step, now: clock() });
    ok = result.ok && (await useStep(db, userId, result.step)); // the database makes "only once" safe even in a race
  } else if (looksLikeBackupCode(code)) {
    ok = usedBackup = await consumeBackupCode(db, userId, code);
  }
  if (!ok) throw new UserError(WRONG_CODE, 401);

  const user = await completeLogin(req, userId);
  return usedBackup ? { user, backupCodesLeft: await countBackupCodesLeft(getDb(req), userId) } : { user };
}

// Stage 'setup', part 1: make a new secret (kept encrypted, not yet switched on) and the QR picture for it.
// Calling it again simply replaces an unconfirmed secret.
export async function startSetup(req, { totpEncKey }) {
  const { userId } = req.pending;
  const secret = newSecret();
  const { rows } = await query(
    `UPDATE app_user SET totp_secret_enc = $2
      WHERE user_id = $1 AND is_active AND NOT totp_enabled RETURNING email`,
    [userId, encryptSecret(secret, needKey(totpEncKey), userId)],
    getDb(req),
  );
  if (!rows[0]) throw new UserError('Please log in again.', 401);
  const uri = setupUri(secret, rows[0].email);
  return { secret, uri, qr: await qrDataUrl(uri) };
}

// Stage 'setup', part 2: the person types the first code from their app. If right, two-step is switched on, the 8
// backup codes are made (returned ONCE), the action is recorded, and the person is logged in.
export async function confirmSetup(req, code, { totpEncKey, clock = Date.now }) {
  const { userId } = req.pending;
  const key = needKey(totpEncKey);
  const backupCodes = await inTransaction(req, async (db) => {
    const { rows } = await query(
      `SELECT totp_secret_enc FROM app_user WHERE user_id = $1 AND is_active AND NOT totp_enabled FOR UPDATE`,
      [userId],
      db,
    );
    if (!rows[0]) throw new UserError('Please log in again.', 401);
    if (!rows[0].totp_secret_enc) throw new UserError('Please scan the picture with your authenticator app first.', 400);

    const result = checkCode({ secret: decryptSecret(rows[0].totp_secret_enc, key, userId), code, now: clock() });
    if (!result.ok) throw new UserError(WRONG_CODE, 401);

    // remember the step, so this very code cannot be used again at the next login
    await query(
      'UPDATE app_user SET totp_enabled = true, totp_enabled_at = now(), totp_last_step = $2 WHERE user_id = $1',
      [userId, result.step],
      db,
    );
    const codes = await replaceBackupCodes(db, userId);
    await recordAudit(db, userId, userId, 'two_step_enabled');
    return codes;
  });
  const user = await completeLogin(req, userId);
  return { user, backupCodes };
}
