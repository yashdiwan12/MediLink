# Healthcare Appointment Manager

A full-stack, AI-powered healthcare appointment platform featuring separate portals for patients, doctors, and an admin. It manages the full lifecycle of a patient's visit: from AI-driven symptom triage and doctor assignment, to calendar syncing, email notifications, and AI post-visit summaries.

## Features

- **Role-based Access Control**: Separate secure portals for `PATIENT`, `DOCTOR`, and `ADMIN`.
- **AI Triage (Pre-visit)**: Patients input symptoms; an LLM categorizes the urgency, deduces the correct specialization, assigns an available doctor, and generates questions for the doctor.
- **AI Post-visit Summary**: Doctors input clinical notes; an LLM converts them into a patient-friendly summary and structured medication schedule.
- **Double-booking Prevention**: Slot allocation in a Prisma interactive transaction that row-locks the candidate doctors (`SELECT ... FOR UPDATE`), then checks true interval overlap, so simultaneous requests cannot both take a slot. Slot length comes from the doctor's `slotDuration`, and bookings must fall inside the doctor's working hours.
- **Leave Conflict Resolution**: Admin marks doctors on leave, automatically cancelling conflicting appointments and notifying patients.
- **Email via Resend**: Database-backed email queue with immediate dispatch, exponential-backoff retries, and the provider's error stored on each failed row. Admins see delivery counts and can retry failures from the dashboard.
- **Medication Reminders**: Daily reminders only for medications whose prescribed course is still running.
- **Google Calendar OAuth 2.0**: Doctors connect their calendar from the dashboard; appointments sync at the booked clinic-local time.
- **Availability-aware booking**: The time picker only offers times when at least one doctor works, is not on leave, and has no overlapping appointment (past times in the clinic timezone are never offered). If the AI-chosen specialization is busy, the error lists the nearest free times.
- **Privacy by default**: Doctors see only the clinical context for their own appointments (name, age, gender, symptoms, allergies, previous medical history and the optional current medications), never the patient's phone or email. Contact details, including the patient's optional emergency contact, are available only through an emergency lookup that is written to an audit log. Doctors' emails are not exposed to patients, and emails and calendar events carry no symptoms or urgency. Visit summaries and medication reminders are sent as "log in to read" notifications with no medical content, and email bodies are removed from the queue once delivered. Phone numbers are encrypted at rest (AES-256-GCM) and only decrypted by the audited emergency lookup. Only the symptom text (with emails and phone numbers masked) and the age are sent to the AI service. Run `npm run encrypt-phones` once to encrypt numbers stored before this feature existed.
- **Multilingual UI and voice input**: A language drop-down switches the patient-facing site between English, Hindi, Marathi, Bengali, Tamil and Telugu (the choice is remembered; staff dashboards are English only). The symptoms box has a microphone button that uses the browser's built-in speech recognition in the chosen language, and the AI triage understands symptoms written in any language. To add a language, copy `frontend/src/i18n/en.ts`, translate it, and register it in `LanguageContext.tsx`.
- **Complete intake**: Allergies and previous medical history must be filled in or ticked "N/A (Not applicable)", so a doctor can tell "none" apart from "not asked".
- **Password reset**: "Forgot password?" emails a signed, single-use link that expires in 30 minutes; no extra database table is needed.
- **Sign-in lockout**: 5 wrong passwords within 15 minutes lock the account for 15 minutes (even the right password is refused), or until the user resets their password, which unlocks it immediately. The count restarts after 15 quiet minutes and after a successful sign-in. Emails with no account are counted and locked identically, so the responses never reveal who is registered.
- **Locked-down signup**: Public signup creates `PATIENT` or `DOCTOR` accounts only. Admins are created with the seed script.

## Setup Guide

### 1. Prerequisites
- Node.js (v18+)
- PostgreSQL Database
- Groq API Key (for LLM)
- Resend API Key (for email, https://resend.com/api-keys)
- Google Cloud Console Project (for Calendar OAuth 2.0)

### 2. Installation
```bash
# Clone the repo and install dependencies for both frontend and backend
cd backend
npm install
cd ../frontend
npm install
```

### 3. Environment Variables (.env)
Create a `.env` file in the `backend/` directory:

```env
# Database
DATABASE_URL="postgresql://user:password@localhost:5432/healthcare?schema=public"

# Authentication
JWT_SECRET="your-super-secret-jwt-key"

# Encrypts phone numbers in the database (AES-256-GCM); required in production. Back it up:
# a lost key means the stored phone numbers cannot be recovered.
# Generate: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
PHONE_ENCRYPTION_KEY="base64-encoded-32-byte-key"

# AI (Groq)
GROQ_API_KEY="gsk_your_groq_api_key_here"

# Google Calendar OAuth 2.0
GOOGLE_CLIENT_ID="your-google-client-id.apps.googleusercontent.com"
GOOGLE_CLIENT_SECRET="your-google-client-secret"
GOOGLE_REDIRECT_URI="http://localhost:5000/api/calendar/callback"

# Email (Resend)
RESEND_API_KEY="re_your_resend_api_key"
MAIL_FROM="MediLink <onboarding@resend.dev>"

# Where Google OAuth sends doctors back to, and the clinic timezone for calendar events
FRONTEND_URL="http://localhost:5173"
CLINIC_TIMEZONE="Asia/Kolkata"

# Hours before the start up to which patients can reschedule/cancel normal appointments (default 24)
# CHANGE_CUTOFF_HOURS=24
```

> **Resend test mode:** without a verified domain, Resend only sends from `onboarding@resend.dev` and only to the email address of your own Resend account. To email real patients, verify a domain in Resend and set `MAIL_FROM` to an address on it. With no `RESEND_API_KEY` in development, emails are logged to the console instead of sent (in production they are marked `FAILED`).

### 4. Database Setup
```bash
cd backend
npx prisma db push
npx prisma generate

# Create the admin account (admins cannot sign up through the UI)
ADMIN_PASSWORD="choose-a-strong-password" npm run seed
```

The seed also creates demo doctors (default password `password123`, override with `SEED_DOCTOR_PASSWORD`).

### 5. Start Servers
```bash
# Terminal 1: Backend (runs on port 5000)
cd backend
npm run dev

# Terminal 2: Frontend (runs on port 5173)
cd frontend
npm run dev
```

## AI Implementation (LLM Prompts)

We utilize the `openai/gpt-oss-120b` model via Groq for lightning-fast inference.

### Pre-Visit Prompt
```text
Analyse these symptoms and return: urgency level (Low / Medium / High), chief complaint, three suggested questions for the doctor, and the most appropriate medical specialization from this list ONLY: [Cardiology, Neurology, Orthopedics, Dermatology, General Medicine, Pediatrics, Psychiatry, Diagnostic Medicine]. Symptoms: <${symptoms}>

Respond STRICTLY with valid JSON in the following format...
```

### Post-Visit Prompt
```text
Convert these clinical notes into a patient-friendly summary with medication schedule and follow-up steps: <${notes}>

Respond STRICTLY with valid JSON in the following format...
```

## API Documentation Summary

### Auth
- `POST /api/auth/signup`: Register a `PATIENT` or `DOCTOR` (admin signup is rejected with 403).
- `POST /api/auth/login`: Authenticate and receive JWT.
- `POST /api/auth/forgot-password`: Email a password reset link (always returns the same response, so accounts cannot be discovered; rate limited per IP and per address).
- `POST /api/auth/reset-password`: Set a new password using the emailed token (valid 30 minutes, single use).

### Patient
- `POST /api/patient/appointments`: Book an appointment (triggers AI triage). Body: `appointmentDate` (`YYYY-MM-DD`), `startTime` (`HH:MM`), `symptoms`, plus patient details. The end time is derived from the assigned doctor's slot duration. Returns 400 for invalid or out-of-hours slots and 409 when no doctor is free.
- `GET /api/patient/availability?date=YYYY-MM-DD`: Free start times for that date (a time is listed only if a doctor is working, not on leave and not already booked).
- `PATCH /api/patient/appointments/:id/cancel`: Cancel booking (same cutoff rule as rescheduling).
- `PATCH /api/patient/appointments/:id/reschedule`: Move a booking to another free slot (same specialization, current doctor preferred). Normal appointments can be changed until `CHANGE_CUTOFF_HOURS` (default 24) before they start; High-urgency (emergency) appointments can be changed at any time until they begin.
- `GET /api/patient/availability?date=YYYY-MM-DD[&appointmentId=]`: Free times that day; with `appointmentId` limited to that appointment's specialization.
- `GET /api/patient/appointments`: View personal appointments.

### Doctor
- `GET /api/doctor/appointments`: View schedule (no patient phone or email).
- `GET /api/doctor/appointments/:id/emergency-contact`: Patient phone, email and the optional emergency contact (name and phone) for an active or completed appointment of that doctor. Every lookup is recorded in the audit log.
- `POST /api/doctor/appointments/:id/post-visit`: Submit notes, generate AI summary, complete appointment.

### Admin
- `POST /api/admin/doctors/:userId/profile`: Manage doctor profiles (`specialization`, `slotDuration`, `workingHours`).
- `POST /api/admin/doctors/:profileId/leaves`: Mark doctor on leave (auto-cancels conflicting appointments).
- `GET /api/admin/access-logs`: Audit trail of emergency-contact lookups (who, when, which appointment).
- `GET /api/admin/emails`: Email delivery counts plus recent failed/retrying emails with the provider error.
- `POST /api/admin/emails/:id/retry`: Re-queue a failed email.

### Calendar
- `GET /api/calendar/status`: Whether the logged-in doctor has connected Google Calendar.
- `GET /api/calendar/auth`: Returns the Google consent URL (the `state` is a short-lived signed token).
- `GET /api/calendar/callback`: Handles the OAuth callback, saves the refresh token, and redirects back to the frontend.
- `DELETE /api/calendar/disconnect`: Removes the stored token.

## Google Calendar Setup
1. Go to Google Cloud Console.
2. Enable "Google Calendar API".
3. Under "Credentials", create an OAuth 2.0 Client ID.
4. Add `http://localhost:5000/api/calendar/callback` to Authorized redirect URIs. It must match `GOOGLE_REDIRECT_URI` exactly (for production use `https://<your-backend>/api/calendar/callback`).
5. Copy Client ID and Secret to `.env`.
6. While the OAuth consent screen is in *Testing* mode, add each doctor's Google account under **Test users**.
7. Doctors then click **Connect** on their dashboard.
