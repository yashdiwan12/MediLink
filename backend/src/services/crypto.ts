import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import { getPhoneEncryptionKey } from '../config';

// Field-level encryption for sensitive values stored in the database (AES-256-GCM).
// Stored format: "enc:v1:<iv>:<auth tag>:<ciphertext>" (base64url parts). The version prefix
// leaves room for key rotation, and values without the prefix are treated as legacy plaintext.
const PREFIX = 'enc:v1:';

export const isEncrypted = (value: string): boolean => value.startsWith(PREFIX);

export const encryptField = (plain: string | null | undefined): string | null => {
  if (plain === null || plain === undefined || plain === '') return null;
  if (isEncrypted(plain)) return plain;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', getPhoneEncryptionKey(), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return `${PREFIX}${[iv, cipher.getAuthTag(), data].map((b) => b.toString('base64url')).join(':')}`;
};

// Throws if the value was tampered with or the key is wrong, rather than returning garbage.
export const decryptField = (stored: string | null | undefined): string | null => {
  if (stored === null || stored === undefined || stored === '') return null;
  if (!isEncrypted(stored)) return stored;
  const [iv, tag, data] = stored.slice(PREFIX.length).split(':').map((p) => Buffer.from(p, 'base64url'));
  const decipher = createDecipheriv('aes-256-gcm', getPhoneEncryptionKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
};
