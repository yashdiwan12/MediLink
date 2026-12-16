// Environment for the test run. Everything is fixed here so results do not depend on the
// developer's .env (which points at the real database and holds real API keys).
export const TEST_DB_PORT = 54329;
export const TEST_DATABASE_URL = `postgresql://postgres:postgres@127.0.0.1:${TEST_DB_PORT}/postgres?sslmode=disable`;

export const TEST_ENV: Record<string, string> = {
  NODE_ENV: 'test',
  DATABASE_URL: TEST_DATABASE_URL,
  JWT_SECRET: 'test-jwt-secret',
  PHONE_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  CLINIC_TIMEZONE: 'Asia/Kolkata',
  FRONTEND_URL: 'http://localhost:5173',
  CHANGE_CUTOFF_HOURS: '24',
  MAIL_FROM: 'MediLink <test@example.test>',
  GOOGLE_REDIRECT_URI: 'http://localhost:5000/api/calendar/callback',
  // Empty values (not missing ones) stop dotenv from filling them in from .env:
  RESEND_API_KEY: '',     // emails use the console "mock" delivery
  GOOGLE_CLIENT_ID: '',   // Google Calendar sync is skipped
  GOOGLE_CLIENT_SECRET: '',
  GROQ_API_KEY: 'test-key', // the AI service is mocked; this only keeps the SDK constructor happy
};
