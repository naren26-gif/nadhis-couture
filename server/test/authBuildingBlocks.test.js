import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import { closePool } from '../src/db.js';
import { decryptSecret, encryptSecret } from '../src/auth/crypto.js';
import { checkCode, newSecret, setupUri, useStep, qrDataUrl } from '../src/auth/totp.js';
import {
  BACKUP_CODE_COUNT, consumeBackupCode, countBackupCodesLeft, generateBackupCodes, looksLikeBackupCode,
  replaceBackupCodes, revokeAllBackupCodes,
} from '../src/auth/backupCodes.js';
import { recordAudit } from '../src/auth/audit.js';
import { generateSync } from 'otplib';
import { insertTestUser, startRolledBackDb, testKey } from './authHelpers.js';

afterAll(closePool);

describe('secret encryption', () => {
  const key = testKey();
  const userId = crypto.randomUUID();

  it('round-trips and does not store the secret in plain text', () => {
    const stored = encryptSecret('ABCDEFSECRET', key, userId);
    expect(stored).not.toContain('ABCDEFSECRET');
    expect(decryptSecret(stored, key, userId)).toBe('ABCDEFSECRET');
  });

  it('gives a different result each time (random iv)', () => {
    expect(encryptSecret('same', key, userId)).not.toBe(encryptSecret('same', key, userId));
  });

  it('refuses a wrong key, a different user, and tampered data', () => {
    const stored = encryptSecret('ABCDEFSECRET', key, userId);
    expect(() => decryptSecret(stored, testKey(), userId)).toThrow();
    expect(() => decryptSecret(stored, key, crypto.randomUUID())).toThrow();
    const [iv, tag, data] = stored.split('.');
    const flipped = Buffer.from(data, 'base64');
    flipped[0] ^= 1;
    expect(() => decryptSecret([iv, tag, flipped.toString('base64')].join('.'), key, userId)).toThrow();
  });

  it('refuses a key of the wrong size', () => {
    expect(() => encryptSecret('x', Buffer.alloc(16), userId)).toThrow();
  });
});

describe('authenticator codes', () => {
  const secret = newSecret();
  const NOW = 1_800_000_000_000; // a fixed moment, so the tests do not depend on the real clock
  const codeAt = (ms) => generateSync({ secret, epoch: Math.floor(ms / 1000) });

  it('accepts the current code and the neighbouring 30-second steps', () => {
    for (const shift of [-30_000, 0, 30_000]) {
      expect(checkCode({ secret, code: codeAt(NOW + shift), now: NOW }).ok).toBe(true);
    }
  });

  it('refuses codes two steps away, wrong codes and malformed input', () => {
    expect(checkCode({ secret, code: codeAt(NOW - 60_000), now: NOW }).ok).toBe(false);
    expect(checkCode({ secret, code: codeAt(NOW + 60_000), now: NOW }).ok).toBe(false);
    expect(checkCode({ secret, code: '12345', now: NOW }).ok).toBe(false);
    expect(checkCode({ secret, code: 'abcdef', now: NOW }).ok).toBe(false);
    expect(checkCode({ secret, code: '', now: NOW }).ok).toBe(false);
  });

  it('accepts a code typed with a space (123 456)', () => {
    const code = codeAt(NOW);
    expect(checkCode({ secret, code: `${code.slice(0, 3)} ${code.slice(3)}`, now: NOW }).ok).toBe(true);
  });

  it('refuses a step that is not newer than the last one used', () => {
    const first = checkCode({ secret, code: codeAt(NOW), now: NOW });
    expect(checkCode({ secret, code: codeAt(NOW), now: NOW, lastStep: first.step }).ok).toBe(false);
    expect(checkCode({ secret, code: codeAt(NOW - 30_000), now: NOW, lastStep: first.step }).ok).toBe(false);
    expect(checkCode({ secret, code: codeAt(NOW + 30_000), now: NOW, lastStep: first.step }).ok).toBe(true);
  });

  it('builds a setup link and a QR picture', async () => {
    const uri = setupUri(secret, 'someone@example.test');
    expect(uri).toMatch(/^otpauth:\/\/totp\//);
    expect(uri).toContain(`secret=${secret}`);
    expect(await qrDataUrl(uri)).toMatch(/^data:image\/png;base64,/);
  });
});

describe('with the database (rolled back)', () => {
  let ctx;
  let user;
  beforeAll(async () => {
    ctx = await startRolledBackDb();
    user = await insertTestUser(ctx.client);
  });
  afterAll(() => ctx.stop());

  it('lets a time step be used once, and only forward', async () => {
    expect(await useStep(ctx.client, user.user_id, 100)).toBe(true);
    expect(await useStep(ctx.client, user.user_id, 100)).toBe(false); // same code again
    expect(await useStep(ctx.client, user.user_id, 99)).toBe(false); // older code
    expect(await useStep(ctx.client, user.user_id, 101)).toBe(true);
  });

  it('makes 8 readable-once backup codes and stores only hashes', async () => {
    const codes = await replaceBackupCodes(ctx.client, user.user_id);
    expect(codes).toHaveLength(BACKUP_CODE_COUNT);
    expect(new Set(codes).size).toBe(BACKUP_CODE_COUNT);
    codes.forEach((c) => expect(looksLikeBackupCode(c)).toBe(true));
    const { rows } = await ctx.client.query('SELECT code_hash FROM app_user_backup_code WHERE user_id = $1', [user.user_id]);
    expect(rows).toHaveLength(BACKUP_CODE_COUNT);
    rows.forEach((r) => expect(r.code_hash).toMatch(/^\$2[aby]\$/));
    expect(await countBackupCodesLeft(ctx.client, user.user_id)).toBe(BACKUP_CODE_COUNT);
  });

  it('accepts each backup code once (also typed in lower case, without the dash)', async () => {
    const codes = await replaceBackupCodes(ctx.client, user.user_id);
    expect(await consumeBackupCode(ctx.client, user.user_id, codes[0])).toBe(true);
    expect(await consumeBackupCode(ctx.client, user.user_id, codes[0])).toBe(false);
    expect(await consumeBackupCode(ctx.client, user.user_id, codes[1].toLowerCase().replace('-', ''))).toBe(true);
    expect(await countBackupCodesLeft(ctx.client, user.user_id)).toBe(BACKUP_CODE_COUNT - 2);
  });

  it('refuses wrong codes and another user\'s code', async () => {
    const other = await insertTestUser(ctx.client);
    const codes = await replaceBackupCodes(ctx.client, user.user_id);
    expect(await consumeBackupCode(ctx.client, user.user_id, 'AAAAA-AAAAA')).toBe(false);
    expect(await consumeBackupCode(ctx.client, user.user_id, 'not a code')).toBe(false);
    expect(await consumeBackupCode(ctx.client, other.user_id, codes[0])).toBe(false);
  });

  it('stops old codes working when a new set is made or all are revoked', async () => {
    const oldCodes = await replaceBackupCodes(ctx.client, user.user_id);
    const newCodes = await replaceBackupCodes(ctx.client, user.user_id);
    expect(await consumeBackupCode(ctx.client, user.user_id, oldCodes[0])).toBe(false);
    expect(await countBackupCodesLeft(ctx.client, user.user_id)).toBe(BACKUP_CODE_COUNT);
    await revokeAllBackupCodes(ctx.client, user.user_id);
    expect(await consumeBackupCode(ctx.client, user.user_id, newCodes[0])).toBe(false);
    expect(await countBackupCodesLeft(ctx.client, user.user_id)).toBe(0);
  });

  it('records who did what, and the log cannot be edited', async () => {
    const actor = await insertTestUser(ctx.client, { role: 'owner' });
    await recordAudit(ctx.client, actor.user_id, user.user_id, 'user_deactivated', { note: 'test' });
    const { rows } = await ctx.client.query(
      'SELECT action, detail, created_at FROM app_user_audit WHERE target_user_id = $1', [user.user_id]);
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe('user_deactivated');
    expect(rows[0].detail).toEqual({ note: 'test' });
    expect(rows[0].created_at).toBeTruthy();
    await ctx.client.query('SAVEPOINT s');
    await expect(ctx.client.query('UPDATE app_user_audit SET action = $1', ['user_created'])).rejects.toThrow();
    await ctx.client.query('ROLLBACK TO SAVEPOINT s');
    await ctx.client.query('SAVEPOINT s2');
    await expect(ctx.client.query('DELETE FROM app_user_audit')).rejects.toThrow();
    await ctx.client.query('ROLLBACK TO SAVEPOINT s2');
  });
});

describe('backup code generator', () => {
  it('makes distinct codes without look-alike characters', () => {
    const codes = generateBackupCodes(50);
    expect(new Set(codes).size).toBe(50);
    codes.forEach((c) => expect(c).toMatch(/^[A-HJKMNP-Z2-9]{5}-[A-HJKMNP-Z2-9]{5}$/));
  });
});
