# MediLink: Healthcare Appointment Manager

[![CI](https://github.com/yashdiwan12/MediLink/actions/workflows/ci.yml/badge.svg)](https://github.com/yashdiwan12/MediLink/actions/workflows/ci.yml)

A full-stack, AI-powered healthcare appointment platform with separate portals for patients, doctors and an admin. It manages the whole lifecycle of a visit: AI symptom triage and doctor assignment, availability-aware booking, rescheduling, calendar sync, email notifications and AI post-visit summaries. Privacy is a design goal, not an afterthought: doctors only see what they need, sensitive contact details are encrypted and audited, and the site works in six languages with voice input. See [System_Design.md](System_Design.md) for the architecture and the reasoning behind the key decisions.

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | React 19, Vite, Tailwind CSS, React Router, Axios |
| Backend | Node.js, Express 5, TypeScript |
| Database | PostgreSQL (Neon in production), Prisma 7 |
| AI | Groq (`openai/gpt-oss-120b`) |
| Email | Resend, with a database-backed retry queue |
| Calendar | Google Calendar API (OAuth 2.0) |
| Auth | JWT, bcrypt |
| Testing | Vitest, Supertest, Testing Library, PGlite (in-memory Postgres) |
| Hosting | Render (API), Render static site or Vercel (frontend), GitHub Actions (CI) |

## Features

**Booking**
- **AI triage (pre-visit)**: The patient describes their symptoms; an LLM rates urgency, picks the right specialization, writes a chief complaint and suggests questions for the doctor. Symptoms can be typed or spoken, in any language.
- **Availability-aware booking**: The time picker only offers times when at least one doctor works, is not on leave and has no overlapping appointment (past times in the clinic timezone are never offered). If the AI-chosen specialization is busy, the error lists the nearest free times.
- **Double-booking prevention**: Slot allocation runs in a Prisma interactive transaction that row-locks the candidate doctors (`SELECT ... FOR UPDATE`) and then checks true interval overlap, so simultaneous requests cannot both take a slot. Slot length comes from the doctor's `slotDuration`, and bookings must fall inside working hours (lunch breaks included).
- **Rescheduling and cancelling**: Patients can move or cancel their own appointments. Normal appointments can be changed up to 24 hours before they start (configurable with `CHANGE_CUTOFF_HOURS`). Appointments the AI rated High urgency have no time limit until they begin. The current doctor is kept when free, otherwise a colleague with the same specialization takes over.
- **Complete intake**: Allergies and previous medical history must be filled in or ticked "N/A (Not applicable)", so a doctor can tell "none" apart from "not asked". An **emergency contact (name and phone) is mandatory** for every booking, so a doctor always has someone to call; current medications are the only optional field.
- **Leave conflict resolution**: When an admin marks a doctor on leave, that day's appointments are cancelled automatically and the patients are notified.

**After the visit**
- **AI post-visit summary**: Doctors enter clinical notes; an LLM turns them into a patient-friendly summary and a structured medication schedule. If the AI is down, the visit is not completed and no made-up text is saved.
- **Medication reminders**: Daily reminders, only for medications whose prescribed course is still running.

**Privacy and security**
- **Need-to-know access**: Doctors see the clinical context for their own appointments (name, age, gender, symptoms, allergies, history, medications), never the patient's phone or email. Contact details, including the emergency contact, are available only through an emergency lookup that is written to an audit log (admins can read it). Doctors' emails are not exposed to patients.
- **Encrypted at rest**: Phone numbers are stored with AES-256-GCM and only decrypted by the audited emergency lookup. Patients never get phone numbers back from the API.
- **Email is not a private channel**: Emails and calendar events carry no symptoms, urgency or medical details. Visit summaries and reminders are "log in to read" notifications, and email bodies are removed from the queue once delivered.
- **Minimal data to the AI**: Only the symptom text (with emails and phone numbers masked) and the age are sent to the AI service.
- **Sign-in lockout**: 5 wrong passwords within 15 minutes lock the account for 15 minutes (even the right password is refused), or until the user resets their password. The count restarts after 15 quiet minutes and after a successful sign-in. Emails with no account are counted and locked identically, so responses never reveal who is registered.
- **Password reset**: "Forgot password?" emails a signed, single-use link that expires in 30 minutes. Responses are identical whether or not the account exists, and requests are rate limited.
- **Locked-down signup**: Public signup creates `PATIENT` or `DOCTOR` accounts only. Admins are created with the seed script.

**Platform**
- **Role-based access control**: Separate portals for `PATIENT`, `DOCTOR` and `ADMIN`.
- **Email via Resend**: Database-backed queue with immediate dispatch, exponential-backoff retries (2, 4, 8, 16 minutes), permanent-failure detection and the provider's error stored on each failed row. Admins see delivery counts and can retry failures from the dashboard.
- **Google Calendar**: Doctors connect their calendar from the dashboard; appointments sync at the booked clinic-local time and follow reschedules and cancellations.
- **Multilingual UI and voice input**: A language drop-down switches the patient-facing site between English, Hindi, Marathi, Bengali, Tamil and Telugu (the choice is remembered; staff dashboards are English only). The symptoms box has a microphone button that uses the browser's built-in speech recognition in the chosen language. To add a language, copy `frontend/src/i18n/en.ts`, translate it, and register it in `LanguageContext.tsx`; the tests flag any missing key.
- **Free-tier friendly**: The login page wakes the sleeping server and database while the user types, and explains the wait if sign-in is slow.

## Project Structure

```text
backend/
  prisma/schema.prisma      Data model (User, DoctorProfile, Appointment, Leave, EmailQueue, AccessLog)
  src/
    app.ts                  Express app (no side effects, so tests can import it)
    index.ts                Startup: config checks, background jobs, listen
    config.ts               Environment-driven settings
    routes/                 auth, patient, doctor, admin, calendar
    services/               booking, scheduling, ai, email, calendar, crypto, loginLockout
    jobs/                   email retry sweep, daily medication reminders
    middleware/             auth, rate limiting
  tests/                    Unit and integration tests (Vitest + Supertest + PGlite)
frontend/
  src/
    pages/                  Login, Home, booking, My Appointments, doctor and admin dashboards
    i18n/                   Six languages, language context and switcher
    hooks/                  Speech-to-text hook
  tests/                    Component and logic tests (Vitest + Testing Library)
System_Design.md            Architecture and design decisions (the full design document)
docs/SYSTEM_DESIGN.md       Pointer to System_Design.md
render.yaml                 Render deployment blueprint
.github/workflows/ci.yml    GitHub Actions: type-check, lint, tests and build
```

## Setup Guide

### 1. Prerequisites
- Node.js 22 or newer
- PostgreSQL database
- Groq API key (for the LLM)
- Resend API key (for email, https://resend.com/api-keys)
- Google Cloud project (for Calendar OAuth 2.0)

### 2. Installation
```bash
# Install dependencies for both backend and frontend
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

The frontend reads `VITE_API_URL` (defaults to `http://localhost:5000/api`).

### 4. Database Setup
```bash
cd backend
npx prisma db push
npx prisma generate

# Create the admin account (admins cannot sign up through the UI)
ADMIN_PASSWORD="choose-a-strong-password" npm run seed
```

The seed also creates demo doctors (default password `password123`, override with `SEED_DOCTOR_PASSWORD`). Change these before putting a deployment in front of anyone.

### 5. Start Servers
```bash
# Terminal 1: Backend (runs on port 5000)
cd backend
npm run dev

# Terminal 2: Frontend (runs on port 5173)
cd frontend
npm run dev
```

### Backend scripts

| Command | What it does |
|---|---|
| `npm run dev` | Start the API with auto-reload |
| `npm run build` / `npm start` | Compile TypeScript and run the production build |
| `npm test` | Run the backend test suite |
| `npm run seed` | Create the admin account and demo doctors (needs `ADMIN_PASSWORD`) |
| `npm run reset-admin` | Set a new password for an existing admin (needs `ADMIN_PASSWORD`) |
| `npm run encrypt-phones` | One-time, safe to re-run: encrypt phone numbers stored before encryption existed |

## Testing

```bash
cd backend  && npm test     # 211 tests: unit + integration, against a throwaway in-memory Postgres
cd frontend && npm test     # 121 component and logic tests (Vitest + Testing Library)
```

No Docker, database or API keys are needed. The backend tests start their own in-memory Postgres ([PGlite](https://pglite.dev)), create the schema in it, and call the real Express app through Supertest. The AI service, Resend and Google are replaced with fakes, so the tests are fast, free and repeatable. A guard in `backend/tests/setup.ts` refuses to run unless the database is local, so the tests can never touch real data.

| Area | What is checked |
|---|---|
| Booking | free-slot availability, working hours, lunch breaks, leave, past times, double-booking (including two simultaneous requests), overlapping appointments, auto-assignment to another doctor, nearest-free-time suggestions |
| Reschedule / cancel | the 24-hour rule and its exact boundary, the emergency (High urgency) exemption, "already started", doctor fallback, calendar and email side effects |
| Privacy | what doctors can and cannot see, the audited emergency-contact lookup, patients never receiving phone numbers, encryption at rest, no medical details in emails or calendar events, what is sent to the AI |
| Accounts | signup rules, login, the 5-attempt lockout and its unlock paths, no account discovery, password reset (single-use links, expiry) |
| Email queue | delivery, permanent vs temporary failures, exponential back-off, give-up after 5 tries, body removal after delivery |
| Google Calendar | signed OAuth state, every redirect outcome, connect and disconnect (Google itself is faked) |
| Admin | access control, profile validation, leave handling, email dashboard, audit log |
| Frontend | login messages and the slow-server notice, booking form (N/A boxes, voice input), reschedule and cancel, language switching, translation completeness |

The suite was also checked the hard way: deliberately breaking the app (for example, letting doctors see phone numbers, or removing the lockout) makes the matching tests fail. GitHub Actions (`.github/workflows/ci.yml`) runs both suites, the type-check, lint and the production build on every push.

Not covered by automated tests: the real Google consent screen, the live Groq and Resend services, and a real microphone. Check those by hand.

## AI Implementation (LLM Prompts)

The app uses the `openai/gpt-oss-120b` model via Groq. Only the symptom text and age go to the model: no name, phone, email, allergies or contact details, and emails and phone numbers typed into the free text are masked first.

### Pre-Visit Prompt
```text
Analyse these symptoms and return: urgency level (Low / Medium / High), chief complaint, three suggested questions for the doctor, and the most appropriate medical specialization from this list ONLY: [Cardiology, Neurology, Orthopedics, Dermatology, General Medicine, Pediatrics, Psychiatry, Diagnostic Medicine]. Patient age: <age> years. The symptoms may be written in any language; always answer in English. Symptoms: <masked symptoms>

Respond STRICTLY with valid JSON in the following format...
```

### Post-Visit Prompt
```text
Convert these clinical notes into a patient-friendly summary with medication schedule and follow-up steps: <masked notes>

Respond STRICTLY with valid JSON in the following format...
```

If the AI call fails, booking returns 503 and the visit is not completed: there is deliberately no fallback that guesses a specialization or invents a summary.

## API Documentation Summary

### Platform
- `GET /api/health`: Liveness check (used by the host; never touches the database).
- `GET /api/warmup`: Wakes the database and reports `{ ok, db }`. Called by the login page; rate limited, never fails.

### Auth
- `POST /api/auth/signup`: Register a `PATIENT` or `DOCTOR` (admin signup is rejected with 403).
- `POST /api/auth/login`: Authenticate and receive a JWT. A wrong password returns 400 with `attemptsRemaining`; the 5th wrong attempt locks the account and returns 429 with `locked`, `retryAfterSeconds` and a `Retry-After` header.
- `POST /api/auth/forgot-password`: Email a password reset link (always the same response; rate limited per IP and per address).
- `POST /api/auth/reset-password`: Set a new password using the emailed token (valid 30 minutes, single use). Also clears any lockout.

### Patient
- `GET /api/patient/doctors?specialization=`: Search doctors (no email addresses are returned).
- `GET /api/patient/availability?date=YYYY-MM-DD[&appointmentId=]`: Free start times that day (a time is listed only if a doctor is working, not on leave and not already booked). With `appointmentId` (when rescheduling) only that appointment's specialization is considered and its own slot counts as free.
- `POST /api/patient/appointments`: Book an appointment (runs AI triage). Body: `appointmentDate` (`YYYY-MM-DD`), `startTime` (`HH:MM`), `symptoms`, `patientName`, `patientAge`, `patientGender`, `patientPhone` (10 digits), `allergies` and `medicalHistory` (text or `N/A`), the mandatory `emergencyContactName` and `emergencyContactPhone` (10 digits), and optionally `currentMedications`. The end time comes from the assigned doctor's slot duration. Returns 400 for invalid or out-of-hours slots, 409 when no doctor is free (with `suggestedTimes`), and 503 if the AI is unavailable.
- `GET /api/patient/appointments`: The patient's own appointments, each with `canModify`.
- `PATCH /api/patient/appointments/:id/reschedule`: Move a booking to another free slot (same specialization, current doctor preferred). Body: `appointmentDate`, `startTime`. Returns 403 inside the cut-off window unless the appointment is High urgency.
- `PATCH /api/patient/appointments/:id/cancel`: Cancel a booking (same cut-off rule).

### Doctor
- `GET /api/doctor/appointments`: View schedule (no patient phone, email or emergency contact).
- `GET /api/doctor/appointments/:id/emergency-contact`: Patient phone, email and emergency contact for an active or completed appointment of that doctor. Every lookup is recorded in the audit log.
- `POST /api/doctor/appointments/:id/post-visit`: Submit notes, generate the AI summary, complete the appointment.

### Admin
- `GET /api/admin/doctors`: List doctors with their profiles and leave.
- `POST /api/admin/doctors/:userId/profile`: Create or update a doctor profile (`specialization`, `slotDuration`, `workingHours`).
- `POST /api/admin/doctors/:profileId/leaves`: Mark a doctor on leave (auto-cancels that day's appointments).
- `GET /api/admin/access-logs`: Audit trail of emergency-contact lookups (who, when, which appointment).
- `GET /api/admin/emails`: Email delivery counts plus recent failed or retrying emails with the provider error.
- `POST /api/admin/emails/:id/retry`: Re-queue a failed email.

### Calendar
- `GET /api/calendar/status`: Whether the logged-in doctor has connected Google Calendar.
- `GET /api/calendar/auth`: Returns the Google consent URL (the `state` is a short-lived signed token).
- `GET /api/calendar/callback`: Handles the OAuth callback, saves the refresh token and redirects back to the frontend.
- `DELETE /api/calendar/disconnect`: Removes the stored token.

## Google Calendar Setup
1. Go to Google Cloud Console.
2. Enable "Google Calendar API".
3. Under "Credentials", create an OAuth 2.0 Client ID.
4. Add `http://localhost:5000/api/calendar/callback` to Authorized redirect URIs. It must match `GOOGLE_REDIRECT_URI` exactly (for production use `https://<your-backend>/api/calendar/callback`).
5. Copy the Client ID and Secret to `.env`.
6. While the OAuth consent screen is in *Testing* mode, add each doctor's Google account under **Test users** (and note that Google expires refresh tokens after 7 days in that mode).
7. Doctors then click **Connect** on their dashboard.

## Deployment

`render.yaml` describes the backend web service and a static frontend. `frontend/vercel.json` lets the frontend run on Vercel instead.

1. **Database**: Create a PostgreSQL database (for example on Neon) and run `npx prisma db push` against it.
2. **Backend environment variables**: `DATABASE_URL`, `JWT_SECRET`, `PHONE_ENCRYPTION_KEY`, `GROQ_API_KEY`, `RESEND_API_KEY`, `MAIL_FROM`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `FRONTEND_URL` and `CLINIC_TIMEZONE`. The server refuses to start in production without `JWT_SECRET` and a valid `PHONE_ENCRYPTION_KEY`, so set them **before** deploying.
3. **Frontend**: set `VITE_API_URL` to `https://<your-backend>/api`.
4. **After the first deploy**: create the admin with `npm run seed`, and if the database already holds phone numbers, run `npm run encrypt-phones` once.

## Known Limitations

- **Cold starts**: On free hosting the server and database sleep when idle, so the first request after a quiet period can take up to a minute. The login page wakes them early and explains the wait.
- **Email delivery**: Until a sending domain is verified in Resend, email only reaches the Resend account owner's address.
- **Single instance**: Rate limits and the lockout for unknown emails live in memory, which is fine for one server. Several instances would need a shared store such as Redis.
- **Languages**: The patient-facing pages are translated. Staff dashboards, emails and server error messages are English only. Have a native speaker review the translations before relying on them.
- **Voice input**: It depends on the browser's speech service (Chrome, Edge and Safari; not Firefox), and the audio is processed online by that service.
- **Older appointments**: Appointments booked before the emergency contact became mandatory have none on file; the emergency lookup returns `null` for those.
