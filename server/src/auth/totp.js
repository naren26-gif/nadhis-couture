// Authenticator-app codes (TOTP, 6 digits, 30 seconds).
// A code is accepted if it matches the current 30-second step or the one just before/after (phone clocks drift),
// and only if its step is newer than the last one used by that user, so a code can never be used twice.
import { generateSecret, generateURI, verifySync } from 'otplib';
import QRCode from 'qrcode';
import { query } from '../db.js';

const ISSUER = "Nadhi's Couture";

export function newSecret() {
  return generateSecret();
}

export function setupUri(secret, email) {
  return generateURI({ issuer: ISSUER, label: email, secret });
}

// The QR picture is drawn here on our server, so the secret is never sent to an outside website.
export function qrDataUrl(uri) {
  return QRCode.toDataURL(uri, { margin: 1, width: 240 });
}

export function looksLikeTotpCode(input) {
  return /^\d{6}$/.test(String(input).replace(/\s/g, ''));
}

// Pure check (no database). Returns { ok, step }. `now` (milliseconds) can be set by tests.
export function checkCode({ secret, code, lastStep = null, now = Date.now() }) {
  const token = String(code).replace(/\s/g, '');
  if (!/^\d{6}$/.test(token)) return { ok: false };
  const result = verifySync({ secret, token, epoch: Math.floor(now / 1000), epochTolerance: 30 });
  if (!result.valid) return { ok: false };
  if (lastStep !== null && lastStep !== undefined && result.timeStep <= Number(lastStep)) return { ok: false };
  return { ok: true, step: result.timeStep };
}

// Remember that this step has been used. One atomic statement: if two requests race with the same code,
// only one of them updates a row, so only one succeeds.
export async function useStep(db, userId, step) {
  const { rowCount } = await query(
    `UPDATE app_user SET totp_last_step = $2
      WHERE user_id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2)`,
    [userId, step],
    db,
  );
  return rowCount === 1;
}
