import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import authRoutes from './routes/auth';
import adminRoutes from './routes/admin';
import patientRoutes from './routes/patient';
import doctorRoutes from './routes/doctor';
import calendarRoutes from './routes/calendar';
import { startMedicationRemindersJob } from './jobs/reminders';
import { startEmailQueueJob } from './jobs/emailRetries';
import { getJwtSecret, getPhoneEncryptionKey } from './config';
import { prisma } from './db';
import { rateLimit } from './middleware/rateLimit';

dotenv.config();
getJwtSecret(); // fail fast at startup if JWT_SECRET is missing in production
getPhoneEncryptionKey(); // ...and if the phone encryption key is missing or malformed

const app = express();
// Render (and most hosts) sit behind one reverse proxy; without this every request appears to
// come from the proxy's IP and per-IP rate limits would apply to all users together.
app.set('trust proxy', 1);
const PORT = process.env.PORT || 5000;

app.use(cors());
app.use(express.json());

// Basic health check route
app.get('/api/health', (req, res) => {
  res.status(200).json({ status: 'ok', message: 'Healthcare Appointment Manager API is running' });
});

// Wake-up call for the login page. On free hosting both this server and the database go to sleep
// when idle and take a while to start, so the page calls this as soon as it opens; by the time the
// person has typed their password everything is warm. It never fails (db:false just means the
// database is still starting) and it is kept separate from /api/health, which hosts use to decide
// whether to restart the service.
app.get('/api/warmup', rateLimit({ windowMs: 60_000, max: 30 }), async (req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.status(200).json({ ok: true, db: true });
  } catch {
    res.status(200).json({ ok: true, db: false });
  }
});

// Authentication Routes
app.use('/api/auth', authRoutes);

// Admin Routes
app.use('/api/admin', adminRoutes);

// Doctor Routes
app.use('/api/doctor', doctorRoutes);

// Patient Routes
app.use('/api/patient', patientRoutes);

// Calendar Routes
app.use('/api/calendar', calendarRoutes);

// Initialize Background Jobs
startMedicationRemindersJob();
startEmailQueueJob();

app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
});
