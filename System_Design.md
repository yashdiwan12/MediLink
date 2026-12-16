# System Design: MediLink, Healthcare Appointment Manager

MediLink is a healthcare scheduling platform with three roles (Patient, Doctor, Admin), an AI triage engine, a reliable asynchronous notification layer, and a privacy model designed around the fact that appointment data is health data. This document explains the architecture and the reasoning behind the important decisions. For setup and API usage see the [README](README.md).

## Contents

1. [Design principles](#1-design-principles)
2. [Architecture](#2-architecture)
3. [Data model](#3-data-model)
4. [Booking and double-booking prevention](#4-booking-and-double-booking-prevention)
5. [Rescheduling and cancelling](#5-rescheduling-and-cancelling)
6. [Doctor leave conflict handling](#6-doctor-leave-conflict-handling)
7. [Notifications and the email queue](#7-notifications-and-the-email-queue)
8. [AI integration](#8-ai-integration)
9. [Privacy and security](#9-privacy-and-security)
10. [Languages and voice input](#10-languages-and-voice-input)
11. [Running on free-tier hosting](#11-running-on-free-tier-hosting)
12. [Google Calendar integration](#12-google-calendar-integration)
13. [Testing strategy](#13-testing-strategy)
14. [Code structure](#14-code-structure)
15. [Trade-offs and future work](#15-trade-offs-and-future-work)
16. [Architecture summary](#16-architecture-summary)

---

## 1. Design principles

- **Privacy by default.** Every piece of personal data has a reason to exist, a narrow set of people who can see it, and (for the most sensitive items) an audit trail. When in doubt, a value is hidden, encrypted or left out.
- **Fail loudly, never fake it.** If the AI is down, booking returns `503` instead of guessing a specialization, and a visit is not completed with an invented summary. A wrong answer in healthcare is worse than a retry.
- **Solve it in the database where possible.** Concurrency is handled with PostgreSQL row locks and transactions, and the email queue is a table, so there is no Redis, message broker or lock service to run.
- **Never block a user on a third party.** Email, Google Calendar and AI summaries sit behind queues, background work or clear error paths. A provider outage must not corrupt the schedule.
- **Cheap to run.** The whole system runs on free tiers (Render, Neon, Groq, Resend). Cold starts are treated as a normal condition and designed around (section 11).
- **Provably correct.** The rules that matter (booking, the 24-hour rule, privacy, lockout) are covered by automated tests that were themselves checked by deliberately breaking the app (section 13).

---

## 2. Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI["React single-page app<br/>6 languages, voice input"]
  end
  UI -- "HTTPS, JSON, JWT" --> API["Express API (TypeScript)<br/>routes, services, background jobs"]
  API -- "Prisma + pg" --> DB[("PostgreSQL<br/>Neon")]
  API -- "triage and summaries" --> LLM["Groq LLM"]
  API -- "email" --> Mail["Resend"]
  API -- "events" --> Cal["Google Calendar"]
  UI -. "speech audio (browser feature)" .-> Speech["Browser speech service"]
```

- **Frontend:** React 19 + Vite + Tailwind, served as static files (Render static site or Vercel). It talks to the API with a JWT in the `Authorization` header.
- **API:** Express 5 on Render. `app.ts` builds the app; `index.ts` starts it together with two `node-cron` jobs (email sweep every minute, medication reminders daily at 08:00). The jobs run inside the API process, so there is one deployable unit.
- **Database:** PostgreSQL on Neon, accessed through Prisma 7 with the `pg` driver adapter. The schema is applied with `prisma db push`.
- **External services:** Groq (LLM), Resend (email), Google Calendar (OAuth 2.0). Each is wrapped by a service module so routes stay thin and tests can replace them.

---

## 3. Data model

```mermaid
erDiagram
  User ||--o| DoctorProfile : "has (doctors)"
  DoctorProfile ||--o{ Leave : "takes"
  User ||--o{ Appointment : "books (patient)"
  User ||--o{ Appointment : "treats (doctor)"

  User {
    uuid id
    string email "unique, stored lower-case"
    string password "bcrypt hash"
    enum role "ADMIN, DOCTOR, PATIENT"
    int failedLoginAttempts
    datetime lastFailedLoginAt
    datetime lockedUntil
  }
  DoctorProfile {
    string specialization
    json workingHours "per weekday ranges"
    int slotDuration "minutes"
    string googleRefreshToken
  }
  Appointment {
    date appointmentDate
    string startTime "HH:MM clinic time"
    string endTime
    enum status "SCHEDULED, COMPLETED, CANCELLED"
    string symptoms
    string allergies "text or N/A"
    string medicalHistory "text or N/A"
    string currentMedications "optional"
    string emergencyContactName "required for new bookings"
    string emergencyContactPhone "encrypted"
    string patientPhone "encrypted"
    string urgencyLevel "AI: Low, Medium, High"
    json medicationSchedule
  }
```

Other tables: `Leave` (a doctor's day off), `EmailQueue` (outbound email and its delivery state) and `AccessLog` (who looked at sensitive data, section 9).

Decisions worth knowing:

- **Times are clinic-local strings.** `startTime`/`endTime` are `"HH:MM"` in the clinic timezone (`CLINIC_TIMEZONE`, default `Asia/Kolkata`) and the date is stored as UTC midnight. This avoids daylight-saving and server-timezone bugs (Render runs in UTC); "now" is always computed in the clinic timezone.
- **Working hours are JSON**, e.g. `{ "monday": ["09:00-12:00", "14:00-17:00"] }`, which allows lunch breaks. The structure is validated whenever an admin saves it.
- **Allergies and history store the literal `N/A`** when the patient ticks "not applicable", so a doctor can tell "none" from "not asked" without extra columns.
- **Emergency contact columns are nullable** only because appointments created before the contact became mandatory have none. The API requires both fields for every new booking.
- **Lockout state lives on the user row** (`failedLoginAttempts`, `lastFailedLoginAt`, `lockedUntil`), so it survives restarts and works across instances.

---

## 4. Booking and double-booking prevention

### The problem

Two patients can look at the same slot, both see it as free, and both book it. A plain "read, then write" check is not enough: under PostgreSQL's default READ COMMITTED isolation, two transactions can both read the slot as free and both insert.

### The solution: interactive transaction plus row lock

Booking is one atomic unit (`reserveSlot` in `services/booking.ts`), and nothing slow happens while a lock is held:

1. **Validate first.** Date and time are checked (including "not in the past" in clinic time), then symptoms, age, phone, allergies, history and the emergency contact (name and a 10-digit phone, both required). Invalid requests never reach the AI or the database.
2. **Triage before locking.** The AI call (seconds) runs before the transaction, so locks are never held across a network call.
3. **Candidates.** Doctors of the AI-chosen specialization, minus those on leave that date, keeping only those whose working hours fully contain `startTime` to `startTime + slotDuration`. The slot length is each doctor's own, so the server derives the end time.
4. **Lock.** `SELECT ... FOR UPDATE` on the candidate `DoctorProfile` rows, ordered by id to avoid deadlocks. Concurrent bookings for the same doctors queue here.
5. **Overlap check.** Existing `SCHEDULED` appointments are read after the lock and compared by true interval overlap (`start < otherEnd && otherStart < end`), so 10:15 to 10:45 conflicts with 10:00 to 10:30, while back-to-back slots do not. A patient also cannot hold two overlapping appointments.
6. **Assign and write.** The first free doctor gets the appointment. If nobody is free the request fails with `409` and a list of the nearest free times.

```mermaid
sequenceDiagram
  participant P as Patient
  participant A as API
  participant L as Groq
  participant D as PostgreSQL
  P->>A: POST /patient/appointments
  A->>A: validate input and time
  A->>L: symptoms + age only
  L-->>A: specialization, urgency, questions
  A->>D: BEGIN
  A->>D: find doctors, drop leave and out-of-hours
  A->>D: SELECT ... FOR UPDATE (candidate doctors)
  A->>D: read SCHEDULED appointments, check overlap
  A->>D: INSERT appointment (phones encrypted)
  A->>D: COMMIT
  A-->>P: 201 (calendar event and emails run in the background)
```

A second simultaneous request waits at the lock, re-reads the schedule after the first commits, sees the slot taken, and gets `409`. This is covered by a test that fires two bookings at once and expects exactly one `201` and one `409`.

### Availability-aware UI

`GET /patient/availability?date=` returns only the start times at which at least one doctor works, is not on leave and has no overlapping appointment; past times in clinic time are never offered. The booking form uses it, so patients mostly cannot choose an unavailable time in the first place. The server still re-checks everything, because the schedule can change between the picker and the submit.

### Intake rules

Allergies and previous medical history must be answered (text or `N/A`); current medications are optional; an **emergency contact (name and phone) is mandatory**, so a doctor always has someone to call. These are enforced on the server, not just in the form.

---

## 5. Rescheduling and cancelling

Patients can move or cancel their own appointments (`PATCH /patient/appointments/:id/reschedule` and `/cancel`).

**The time rule** (`checkCanChange`, a small pure function with its own tests):

| Appointment | Can be changed |
|---|---|
| Normal (Low or Medium urgency) | until `CHANGE_CUTOFF_HOURS` before it starts (default 24) |
| Emergency (AI rated **High** urgency) | at any time until it actually starts |
| Already started, completed or cancelled | never |

Urgency comes from the AI triage, not from a checkbox, so a patient cannot declare their own appointment an emergency to dodge the rule. The cut-off is configurable because clinics typically use anything from 2 to 24 hours.

**How a reschedule works** (the same transaction and `reserveSlot` as booking):

1. Load the appointment (must belong to the caller), check the time rule, validate the new date and time, and reject a no-op ("that is already your appointment time").
2. Inside a transaction, find a slot for the **same specialization**. The appointment's own current slot is excluded from the overlap checks, so shifting 10:00 to 10:15 is allowed, and the **current doctor is tried first**. If they are busy a colleague with the same specialization is used.
3. A guarded `updateMany` (`status = SCHEDULED`) moves the appointment, so a concurrent cancel cannot be overwritten.
4. After commit: the Google Calendar event is deleted and recreated (possibly on a different doctor's calendar), and the patient, the new doctor and, if the doctor changed, the old doctor are emailed. None of these emails contains clinical details.

`GET /patient/availability?appointmentId=` powers the reschedule panel: it only considers that appointment's specialization and treats its own slot as free.

---

## 6. Doctor leave conflict handling

A doctor granted leave on a future date may already have confirmed appointments. Recording the leave without dealing with them would create silent failures.

When an admin calls `POST /admin/doctors/:profileId/leaves`:

1. **Validate and record.** The date must be real and not in the past, the doctor must exist, and duplicates return `409`.
2. **Identify.** Find the doctor's `SCHEDULED` appointments on that date.
3. **Invalidate.** One bulk `updateMany` sets them to `CANCELLED`.
4. **Side-effects, without blocking the admin.** Delete each Google Calendar event, and queue a cancellation email to each patient asking them to rebook.

Completed appointments and other days are untouched. From then on the leave day is excluded from availability and booking.

---

## 7. Notifications and the email queue

### The problem

Sending email inside a request means a slow provider hangs the user, and a crash or outage loses the email silently.

### The solution: a database-backed queue

- **Enqueue.** `sendEmail()` only inserts a `PENDING` row into `EmailQueue` (a fast write) and returns whether that succeeded, so responses can say "we could not queue your confirmation".
- **Deliver.** Right after queuing, a background pass sends through Resend's HTTP API. A single in-process worker (with a re-run flag) means a row is never sent twice, and a short delay between sends respects Resend's rate limit. A `node-cron` sweep every minute catches anything left over and handles retries.
- **Retry and give up.** A failed email is retried after 2, 4, 8 and 16 minutes; the fifth failure marks it `FAILED`. Errors that retrying cannot fix (4xx other than 429: bad API key, unverified domain, invalid recipient) fail immediately, so one bad address never clogs the queue. Network errors, 429 and 5xx are retried.
- **Visible failures.** The provider's error is stored in `lastError`. Admins see sent, pending and failed counts and can re-queue a failed email. Mutating endpoints also report whether their emails were queued.
- **Crash resilience.** Because the queue lives in PostgreSQL, a restart loses nothing: pending rows are picked up when the server returns.
- **Privacy.** Once an email is delivered its body is replaced with `[body removed after delivery]` and the HTML is dropped, so the database does not hold a plaintext copy of every message (reset links, appointment details). Who, what, when and the provider id are kept for troubleshooting.

### What emails contain

Email is not a private channel. Booking, cancellation, reschedule and leave emails carry names, dates and times only. The post-visit email and the daily medication reminder say that something is ready and link to the app: no diagnosis, drug names or doses. Doctor notification emails omit the chief complaint and urgency.

Medication reminders run daily at 08:00 and only cover medications whose prescribed course (parsed from text such as "2 weeks") is still running.

---

## 8. AI integration

Groq runs `openai/gpt-oss-120b` for two jobs: pre-visit triage and post-visit summaries.

- **Structured output.** Requests use `response_format: json_object` and the prompts demand a fixed JSON shape, so results go straight into the database without string parsing. Suggested questions are filtered to well-formed questions and capped at three.
- **Minimal data.** The triage prompt contains only the symptom text and the age. No name, phone, email, allergies, history, medications or contact details are sent. Emails and phone-like numbers typed into the free text (in any script, including Devanagari, Bengali, Tamil and Telugu digits) are masked first. Names cannot be detected reliably, so the masking reduces risk rather than removing it; post-visit notes are masked the same way.
- **Any language.** The prompt says the symptoms may be in any language and that the answer must be in English, so a patient can speak or type in Hindi while the doctor reads an English chief complaint and the specialization comes back from a fixed English list.
- **Failure policy.** If the call fails or returns something unusable, the request fails with a retryable `503` and nothing is written. There is deliberately no fallback: a guessed specialization assigns the wrong doctor, and a placeholder summary would be emailed to a patient as if it were real.
- **Urgency feeds a rule.** The `High` rating is used by the reschedule rule (section 5), which is another reason a bad AI answer must not be papered over.

---

## 9. Privacy and security

### Need-to-know access

| Who | Sees |
|---|---|
| Treating doctor (schedule) | name, age, gender, symptoms, allergies, history, medications, AI summary. **Not** phone, email or emergency contact |
| Treating doctor (emergency lookup) | patient phone and email, emergency contact name and phone |
| Patient | their own data, but **never phone numbers back from the API** |
| Patient searching doctors | doctor names and specialization, not email addresses |
| Admin | doctor management, email delivery status, the audit log |

### The audited emergency lookup

`GET /doctor/appointments/:id/emergency-contact` is the only way to reach contact details. It works only for the doctor's own, non-cancelled appointments; the UI asks for confirmation first; and **the audit entry is written before the data is returned**, so a lookup cannot happen without leaving a record. Admins can read the log (`AccessLog`: actor, action, appointment, time).

### Encryption at rest

Patient and emergency-contact phone numbers are encrypted in the application with **AES-256-GCM** before they reach the database (`services/crypto.ts`). The stored form is `enc:v1:<iv>:<auth tag>:<ciphertext>`.

- A fresh random IV is used every time; GCM authentication makes tampered ciphertext fail loudly instead of decrypting to garbage.
- The key lives only in the `PHONE_ENCRYPTION_KEY` environment variable (32 random bytes, base64). The server refuses to start in production without it. Losing the key makes the stored numbers unrecoverable, so it must be backed up.
- The `v1` prefix leaves room for key rotation, and values without the prefix are treated as legacy plaintext, which is what lets existing rows keep working until `npm run encrypt-phones` (idempotent) migrates them.
- This protects against a leaked database or backup. It does not protect against someone who has compromised the running server, which holds the key.

### Accounts

- **Signup** creates only `PATIENT` or `DOCTOR` accounts; admins come from the seed script. Emails are stored lower-case and compared case-insensitively. Passwords are bcrypt-hashed.
- **Sessions** are JWTs (7 days). Route groups are protected by `authenticate` plus `authorizeRole`.
- **Password reset** uses a stateless signed token (30 minutes) signed with a *derived* secret so it can never be used as a login token, and bound to a fingerprint of the current password hash, so it stops working the moment the password changes (single use) without needing a table. "Forgot password" answers identically whether or not the account exists and is rate limited per IP and per address.
- **Sign-in lockout.** Five wrong passwords within 15 minutes lock the account for 15 minutes, and a locked account refuses even the right password. The counter resets after 15 quiet minutes and after a successful sign-in; a password reset clears the lock immediately, so a legitimate user is never stuck. Wrong passwords report `attemptsRemaining`, and the lock returns `429` with `Retry-After`.
  - *No account discovery.* Emails with no account are counted and locked by an in-memory tracker with exactly the same responses, and unknown emails still run a dummy bcrypt comparison so timing is similar.
  - *Known trade-off.* Anyone can lock someone else's account by guessing wrong passwords, which is the usual cost of lockouts. The owner is back in 15 minutes or immediately via a reset, and admins are covered by the same rule.
- **Rate limiting** uses a small in-memory fixed-window limiter on password reset and the warm-up endpoint (section 15 explains the single-instance limitation).

### Content that leaves the system

Emails and Google Calendar events contain no symptoms, urgency, history or phone numbers (events use the generic text "Open MediLink for appointment details."). Only symptom text and age go to the AI, with identifiers masked. Voice input uses the browser's own speech service (section 10).

---

## 10. Languages and voice input

### Languages

The patient-facing site (login and password pages, home, booking, My Appointments, navigation) is available in English, Hindi, Marathi, Bengali, Tamil and Telugu.

- **Plain dictionaries, no library.** `en.ts` is the source of truth with flat keys such as `login.attemptsLeft`; each other language is a file of the same shape. `t(key, vars)` fills `{placeholders}` and falls back to English, then to the key itself, so a missing translation never breaks a page.
- **Locale-aware formatting.** Dates and times use `Intl` with the language's locale (so Marathi and Bengali show their own digits), and stored UTC dates are displayed as the same calendar day in any viewer timezone.
- **Remembered choice.** Saved in `localStorage`, otherwise the browser's language, otherwise English; `<html lang>` is kept in sync.
- **Guard rails.** A test fails if any language is missing a key or a `{placeholder}`, if a value was left untranslated, or if the code uses a key that does not exist.
- **Deliberate limits.** Staff dashboards, emails and server error messages stay English. Server errors that matter to patients (attempts left, locked account, slow server) are translated on the client from structured fields (`attemptsRemaining`, `retryAfterSeconds`) rather than from English text. Translations should be reviewed by native speakers.

### Voice input

The symptoms box has a microphone button built on the browser's `SpeechRecognition` API, with the language following the site language. It streams interim text into the box, appends to anything already typed, respects the 2000-character limit, stops on submit or when the language changes, and maps browser errors to translated messages. It needs no server code, but the audio is processed by the browser vendor's speech service (Google in Chrome), which the page says plainly. It is unsupported in Firefox, where the button is disabled with an explanation.

---

## 11. Running on free-tier hosting

Free Render services sleep after about 15 minutes idle and free Neon databases suspend after about 5 minutes, so the first login after a quiet period can take up to a minute.

- **Warm-up call.** The login page calls `GET /api/warmup` as soon as it opens; it runs `SELECT 1`, so both the server and the database wake while the user types. It is rate limited and never fails (`db: false` just means the database is still starting).
- **Health vs warm-up.** `GET /api/health` never touches the database, because hosts use it to decide whether to restart the service, and a sleeping database must not look like a broken server.
- **Honest UI.** If sign-in takes longer than 3 seconds, the page explains that the server is waking up.
- **Sturdier connections.** The database pool uses TCP keep-alive, a 30-second connect timeout (instead of waiting forever) and an error handler, so a connection that Neon closed while idle is logged and replaced.
- **Fail fast on bad configuration.** In production the server will not start without `JWT_SECRET` and a valid `PHONE_ENCRYPTION_KEY`.

---

## 12. Google Calendar integration

- **Connecting.** A doctor clicks Connect; `GET /calendar/auth` returns Google's consent URL with `access_type=offline`, `prompt=consent` and only the `calendar.events` scope. The `state` parameter is a **signed 10-minute token with a single purpose**, not a bare user id, so the callback cannot be forged to attach someone else's Google account to a doctor's profile. The callback verifies it, exchanges the code, stores the refresh token and redirects back to the dashboard with a clear outcome (`connected`, `access_denied`, `invalid_state`, `no_refresh_token`, ...).
- **Syncing.** After a booking commits, an event is created on the assigned doctor's calendar in the clinic timezone, asynchronously so the response is never slowed. The event id is stored so a cancel, leave or reschedule can delete or move it. Calendar failures are logged and never fail a booking.
- **Content.** Events carry only the patient's name and a generic description.
- **Caveats.** While the Google consent screen is in *Testing* mode, doctors must be added as test users and refresh tokens expire after 7 days. Refresh tokens are currently stored unencrypted (section 15).

---

## 13. Testing strategy

| Layer | Tooling | What it covers |
|---|---|---|
| Unit | Vitest | scheduling maths (overlap, working hours, the 24-hour rule), encryption, AI prompt and masking, lockout tracker, rate limiter, reminder parsing |
| Integration | Vitest + Supertest + **PGlite** | the real Express app against a real PostgreSQL engine: auth and lockout, booking, rescheduling, privacy and the audit log, notifications, email queue, Calendar OAuth, admin |
| Frontend | Vitest + Testing Library + jsdom | login messages and slow-server notice, booking form, voice input, reschedule and cancel, language switching, translation completeness |
| CI | GitHub Actions | type-check, lint, both suites and the production build on every push |

Design choices:

- **Real database, fake outside world.** Tests run against an in-memory PostgreSQL (PGlite) with the real schema, so row locks, constraints and queries behave as in production, with no Docker. The AI, Resend and Google are replaced with fakes, so tests are fast, free and deterministic.
- **Safety guard.** The tests wipe tables between runs, so setup refuses to start unless `DATABASE_URL` is local, and test settings are pinned so a developer's real `.env` cannot leak in.
- **Tests that can fail.** After writing the suites, the app was deliberately broken in 20 ways (letting doctors see phone numbers, removing the lockout, storing phones in plaintext, weakening the 24-hour rule, and so on) and every break made the matching tests fail. This also surfaced one real bug (a refused reschedule cleared its own error message).
- **Not automated.** The real Google consent screen, live Groq and Resend, and a real microphone are checked by hand.

---

## 14. Code structure

```text
backend/src
  app.ts            Express app without side effects (importable by tests)
  index.ts          startup checks, background jobs, listen
  config.ts         environment-driven settings and key handling
  routes/           auth, patient, doctor, admin, calendar (thin handlers)
  services/         booking (reserveSlot), scheduling (pure helpers), ai, email,
                    calendar, crypto, loginLockout
  jobs/             emailRetries (queue sweep), reminders (daily)
  middleware/       auth (JWT + roles), rateLimit
frontend/src
  pages/            Login, Home, booking, My Appointments, doctor and admin dashboards
  i18n/             language files, context, switcher
  hooks/            useSpeechToText
```

- Routes are segregated by actor (`/api/auth`, `/patient`, `/doctor`, `/admin`, `/calendar`), with RBAC in middleware.
- **Pure logic lives in `scheduling.ts`** (time maths, overlap, working hours, the change rule) so the rules that matter are easy to test in isolation, and `booking.ts` holds the one transactional slot-reservation routine shared by booking and rescheduling.
- Third-party integrations are isolated in `services/`, which keeps handlers lean and makes them easy to fake in tests.

---

## 15. Trade-offs and future work

- **In-memory rate limits and lockout tracking for unknown emails** are per process. That is fine for one instance, but several instances would need a shared store such as Redis. Real accounts' lockout state is already in the database.
- **No per-IP limit on login.** The per-account lockout slows password guessing on one account, but an attacker can still try many accounts from one address. A per-IP limit would add that protection.
- **Key rotation.** The `enc:v1:` prefix allows it, but there is no re-encryption tool for a new key yet.
- **Other sensitive fields.** Google refresh tokens, names, symptoms and clinical notes are stored unencrypted. Phone numbers were chosen because they identify and contact a person; encrypting more fields is a straightforward extension of `crypto.ts`.
- **CORS is open.** The API accepts requests from any origin. It is token-based, but production should restrict it to the frontend origin.
- **Schema management.** The project uses `prisma db push`; a team setup would switch to versioned migrations.
- **Audit log retention.** The log only grows; a retention policy would be needed in production.
- **Internationalisation.** Staff dashboards, emails and server messages are English only, and the translations need native review.
- **End-to-end tests.** Unit, integration and component tests are in place, but there is no browser-driven test of the full flow.
- **Emergency contact on older data.** Appointments created before the contact became mandatory have none; the lookup returns `null` for those.

---

## 16. Architecture summary

| Concern | Mechanism |
|---|---|
| Concurrent slot booking | Prisma `$transaction` + `SELECT ... FOR UPDATE` + interval-overlap check |
| Availability | per-date free-time computation shared by the picker and the server checks |
| Reschedule and cancel | same reservation routine; 24-hour cut-off, AI-rated High urgency exempt |
| Leave conflicts | bulk cancel + async calendar and email side-effects |
| Email delivery | DB-backed `EmailQueue`, Resend, back-off retries (2, 4, 8, 16 min), errors stored, body removed after delivery |
| Medical data in email and calendar | none: "log in to read" notifications and generic events |
| Sensitive contact data | AES-256-GCM at rest; read only via an audited, need-to-know lookup |
| Emergency contact | mandatory name and phone on every new booking |
| AI | symptom text and age only, identifiers masked, English output, `503` on failure |
| Authentication | bcrypt, JWT, role middleware, signup limited to patient/doctor |
| Brute-force defence | 5 attempts then a 15-minute lock; reset unlocks; no account discovery |
| Password reset | stateless signed token bound to the current password hash |
| Languages and voice | 6 dictionary-based languages; browser speech recognition |
| Free-tier cold starts | `/api/warmup` on page load, honest slow-login notice, sturdy DB pool |
| Calendar sync | Google OAuth2 with a signed, single-purpose `state` and per-doctor refresh tokens |
| Quality | unit + integration (PGlite) + component tests, verified by deliberate breakage, run in CI |
