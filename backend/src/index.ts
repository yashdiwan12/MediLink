import dotenv from 'dotenv';
import app from './app';
import { startMedicationRemindersJob } from './jobs/reminders';
import { startEmailQueueJob } from './jobs/emailRetries';
import { getJwtSecret, getPhoneEncryptionKey } from './config';

dotenv.config();
getJwtSecret(); // fail fast at startup if JWT_SECRET is missing in production
getPhoneEncryptionKey(); // ...and if the phone encryption key is missing or malformed

const PORT = process.env.PORT || 5000;

// Initialize Background Jobs
startMedicationRemindersJob();
startEmailQueueJob();

app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
});
