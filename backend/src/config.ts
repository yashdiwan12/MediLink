import 'dotenv/config';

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
