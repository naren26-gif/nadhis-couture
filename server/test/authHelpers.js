// Helpers for tests that need real app_user rows. Everything happens inside ONE transaction that is rolled back,
// so nothing is left in the dev database (the app role cannot DELETE rows afterwards).
// No real emails or secrets here: addresses end in .example.test, passwords and keys are made up per run.
import crypto from 'node:crypto';
import '../src/config.js';
import { getPool } from '../src/db.js';

export async function startRolledBackDb() {
  const client = await getPool().connect();
  await client.query('BEGIN');
  return {
    client,
    async stop() {
      await client.query('ROLLBACK');
      client.release();
    },
  };
}

// A random throw-away encryption key (the real TOTP_ENC_KEY from .env is never used in tests).
export function testKey() {
  return crypto.randomBytes(32);
}

export function fakeEmail(label = 'user') {
  return `${label}-${crypto.randomUUID().slice(0, 8)}@example.test`;
}

export async function insertTestUser(db, { role = 'staff', isActive = true, label, passwordHash = 'not-a-real-hash' } = {}) {
  const { rows } = await db.query(
    `INSERT INTO app_user (email, display_name, password_hash, role, is_active)
     VALUES ($1, $2, $3, $4, $5) RETURNING user_id, email`,
    [fakeEmail(label || role), `Test ${role}`, passwordHash, role, isActive],
  );
  return rows[0];
}
