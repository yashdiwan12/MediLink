import 'dotenv/config';
import { createHash } from 'crypto';

const isProduction = () => process.env.NODE_ENV === 'production';

// JWT signing secret. Refuses to fall back to a guessable default in production.
export const getJwtSecret = (): string => {
  const secret = process.env.JWT_SECRET;
  if (secret) return secret;
  if (isProduction()) {
    throw new Error('JWT_SECRET must be set in production');
  }
  console.warn('JWT_SECRET is not set; using an insecure development secret.');
  return 'dev_only_insecure_secret';
};

// Clinic-local timezone used for appointment times (e.g. Google Calendar events).
export const CLINIC_TIMEZONE = process.env.CLINIC_TIMEZONE || 'Asia/Kolkata';

export const FRONTEND_URL = (process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/$/, '');

export const MAIL_FROM = process.env.MAIL_FROM || 'MediLink <onboarding@resend.dev>';

// Patients can reschedule or cancel a normal appointment until this many hours before it starts
// (clinics typically use 2 to 24). High-urgency appointments are exempt. Set CHANGE_CUTOFF_HOURS to override.
export const CHANGE_CUTOFF_HOURS = (() => {
  const hours = Number(process.env.CHANGE_CUTOFF_HOURS);
  return process.env.CHANGE_CUTOFF_HOURS && Number.isFinite(hours) && hours >= 0 && hours <= 168 ? hours : 24;
})();

// After MAX_LOGIN_ATTEMPTS wrong passwords within LOCKOUT_MS the account is locked for LOCKOUT_MS
// (or until the password is reset). The failure count also starts over after LOCKOUT_MS of quiet.
export const MAX_LOGIN_ATTEMPTS = 5;
export const LOCKOUT_MS = 15 * 60 * 1000;

// AES-256 key (32 bytes, base64) for phone numbers stored in the database.
// Generate one with: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
export const getPhoneEncryptionKey = (): Buffer => {
  const raw = process.env.PHONE_ENCRYPTION_KEY;
  if (raw) {
    const key = Buffer.from(raw, 'base64');
    if (key.length !== 32) throw new Error('PHONE_ENCRYPTION_KEY must be 32 bytes, base64-encoded');
    return key;
  }
  if (isProduction()) {
    throw new Error('PHONE_ENCRYPTION_KEY must be set in production');
  }
  console.warn('PHONE_ENCRYPTION_KEY is not set; using an insecure development key.');
  return createHash('sha256').update('dev_only_insecure_phone_key').digest();
};
