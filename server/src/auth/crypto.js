// Encrypts a user's authenticator secret before it is stored (AES-256-GCM).
// Stored form: "iv.tag.ciphertext", each part base64. The user's id is bound in as "associated data", so a secret copied
// from one user's row into another's fails to decrypt. Any tampering also fails (GCM checks integrity).
import crypto from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';

function checkKey(key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('The encryption key must be exactly 32 bytes.');
}

export function encryptSecret(plain, key, userId) {
  checkKey(key);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  cipher.setAAD(Buffer.from(String(userId), 'utf8'));
  const encrypted = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString('base64')).join('.');
}

export function decryptSecret(stored, key, userId) {
  checkKey(key);
  try {
    const [iv, tag, encrypted] = String(stored).split('.').map((part) => Buffer.from(part, 'base64'));
    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
    decipher.setAAD(Buffer.from(String(userId), 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  } catch {
    // never reveal why (wrong key, wrong user, damaged data)
    throw new Error('Could not read the saved two-step secret.');
  }
}
