import { afterEach, describe, expect, it } from 'vitest';
import { decryptField, encryptField, isEncrypted } from '../../src/services/crypto';
import { getPhoneEncryptionKey } from '../../src/config';

const ORIGINAL_KEY = process.env.PHONE_ENCRYPTION_KEY;
const ORIGINAL_ENV = process.env.NODE_ENV;
afterEach(() => {
  process.env.PHONE_ENCRYPTION_KEY = ORIGINAL_KEY;
  process.env.NODE_ENV = ORIGINAL_ENV;
});

describe('field encryption (AES-256-GCM)', () => {
  it('round-trips a value and hides the plaintext', () => {
    const stored = encryptField('9876543210')!;
    expect(isEncrypted(stored)).toBe(true);
    expect(stored).not.toContain('9876543210');
    expect(decryptField(stored)).toBe('9876543210');
  });

  it('handles non-ASCII text', () => {
    expect(decryptField(encryptField('फ़ोन ९८७६'))).toBe('फ़ोन ९८७६');
  });

  it('uses a fresh random IV each time', () => {
    expect(encryptField('9876543210')).not.toBe(encryptField('9876543210'));
  });

  it('treats null, undefined and empty strings as "no value"', () => {
    expect(encryptField(null)).toBeNull();
    expect(encryptField(undefined)).toBeNull();
    expect(encryptField('')).toBeNull();
    expect(decryptField(null)).toBeNull();
    expect(decryptField('')).toBeNull();
  });

  it('does not double-encrypt', () => {
    const stored = encryptField('9876543210')!;
    expect(encryptField(stored)).toBe(stored);
  });

  it('passes legacy plaintext through, so old rows keep working until migrated', () => {
    expect(decryptField('9876543210')).toBe('9876543210');
  });

  it('refuses tampered ciphertext instead of returning garbage', () => {
    const parts = encryptField('9876543210')!.split(':');
    parts[parts.length - 1] = Buffer.from('tampered!').toString('base64url');
    expect(() => decryptField(parts.join(':'))).toThrow();
  });

  it('cannot be read with a different key', () => {
    const stored = encryptField('9876543210')!;
    process.env.PHONE_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString('base64');
    expect(() => decryptField(stored)).toThrow();
  });
});

describe('encryption key configuration', () => {
  it('accepts a 32-byte base64 key', () => {
    expect(getPhoneEncryptionKey()).toHaveLength(32);
  });

  it('rejects a key of the wrong length', () => {
    process.env.PHONE_ENCRYPTION_KEY = Buffer.alloc(16, 1).toString('base64');
    expect(() => getPhoneEncryptionKey()).toThrow(/32 bytes/);
  });

  it('is mandatory in production', () => {
    delete process.env.PHONE_ENCRYPTION_KEY;
    process.env.NODE_ENV = 'production';
    expect(() => getPhoneEncryptionKey()).toThrow(/must be set in production/);
  });
});
