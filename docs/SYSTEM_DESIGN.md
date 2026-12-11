# Healthcare Appointment & Follow-up Manager - System Design

## 1. Concurrency & Slot Conflicts (Double-Booking Prevention)
Bookings run inside an **interactive Prisma transaction** (`prisma.$transaction`). A plain read-then-write check is not enough on its own: PostgreSQL's default isolation level (READ COMMITTED) lets two transactions both read a slot as free and both insert. So the transaction also takes an explicit row lock.
- **Step A (validate):** Input is validated first (date, `HH:MM` time, symptoms), then the AI triage call runs *before* any lock is held.
- **Step B (candidates):** Doctors of the recommended specialization who are not on leave and whose working hours fully contain the slot are selected. The slot length is each doctor's `slotDuration`, so the end time is derived on the server.
- **Step C (lock):** `SELECT ... FOR UPDATE` locks the candidate `DoctorProfile` rows, in id order to avoid deadlocks. A concurrent booking for the same doctors waits here until this transaction commits.
- **Step D (overlap check):** After the lock, existing `SCHEDULED` appointments are read and compared by true interval overlap (`start < otherEnd && otherStart < end`), so 10:15-10:45 is rejected against 10:00-10:30. A patient also cannot hold two overlapping appointments.
- **Step E (write):** The first free doctor is assigned and the appointment is inserted. If nobody is free the request fails with `409`.
Because the lock is taken before the overlap check is read, a second request re-evaluates the schedule only after the first commits and sees the slot as taken.

## 2. Doctor Leave Conflict Management
When an admin marks a doctor as on leave for a specific date, a conflict resolution algorithm is immediately triggered:
- The system inserts the new `Leave` record.
- It then executes a bulk query to identify all `SCHEDULED` appointments belonging to that doctor on the specified date.
- Using a bulk update operation, those identified appointments are forcefully transitioned to a `CANCELLED` status.
- **Notification Hook:** As the appointments are cancelled, the system triggers the email notification service to immediately alert the affected patients, advising them to reschedule.

## 3. Notification Reliability & Failure Handling
Given that email providers can fail, rate-limit or time out, the notification system is built for resilience:
- **Persistent Queue:** `sendEmail` only inserts a `PENDING` row into the `EmailQueue` table, then triggers a background delivery pass. API responses never wait on the email provider, and queued emails survive a server restart.
- **Resend Delivery:** Rows are delivered through the Resend HTTP API, one at a time with a short delay to respect its rate limit.
- **Retry with Backoff:** A cron sweep runs every minute. A failed email is retried after 2, 4, 8 and 16 minutes (5 attempts in total). Errors that retrying cannot fix (4xx other than 429, such as an invalid API key or unverified domain) mark the email `FAILED` immediately.
- **Visible Failures:** Every failure stores the provider's error in `lastError`. Admins see sent/pending/failed counts and can re-queue failed emails from the dashboard (`GET /api/admin/emails`, `POST /api/admin/emails/:id/retry`). API responses include `notifications.*EmailQueued` so the UI can warn when an email could not even be queued.
- **Graceful Degradation:** The appointment stays booked even if delivery fails, so core business logic is unaffected by a third-party outage.

## 4. LLM Integration & Prompt Quality
The application integrates the Groq API (running `openai/gpt-oss-120b`) for both pre-visit and post-visit summaries.
- **Pre-visit Prompt:** *"Analyse these symptoms and return: urgency level (Low / Medium / High), chief complaint, and three suggested questions for the doctor. Symptoms: <symptoms>"*
- **Post-visit Prompt:** *"Convert these clinical notes into a patient-friendly summary with medication schedule and follow-up steps: <notes>"*
- **Output Enforcement:** The SDK is strictly configured with `response_format: { type: 'json_object' }`. The prompts explicitly command the LLM to return valid JSON matching a specific schema, allowing direct database insertion without messy string parsing.
- **Failure Handling:** If the Groq API times out or returns invalid JSON, the request fails with a retryable 503 instead of guessing: booking with a made-up specialization would assign the wrong doctor, and completing a visit with placeholder text would email the patient a summary that was never generated. Nothing is written in either case, so the user can simply retry.

## 5. Database Schema Design
The PostgreSQL database is managed via Prisma ORM for type safety and easy migrations.
- **User Model:** Serves as the central auth table with an `Enum` for Roles (`ADMIN`, `DOCTOR`, `PATIENT`).
- **DoctorProfile Model:** A 1-to-1 extension of the User model storing `workingHours` (JSON) and `specialization`.
- **Leave Model:** A 1-to-Many relation with DoctorProfile to track days off.
- **Appointment Model:** The core transactional table linking a Patient (User) and Doctor (User). It utilizes native `DateTime` types and stores the AI-generated context (`symptoms`, `patientSummary`, `medicationSchedule` as JSON). 

## 6. API Design & Code Structure
The backend is structured using Node.js, Express, and TypeScript.
- **Middleware:** `auth.ts` validates JWTs and authorizes users based on Role-Based Access Control (RBAC).
- **Domain Routing:** APIs are strictly segregated by actor (`/api/admin`, `/api/patient`, `/api/doctor`).
- **Service Layer:** Third-party integrations (AI, Calendar, Email) are abstracted into the `src/services/` directory. This keeps the route handlers lean and allows easy mocking during testing.
- **Background Jobs:** A `node-cron` job resides in `src/jobs/reminders.ts`, running daily to scan the DB for completed appointments with active medication schedules and dispatching email reminders.

## 7. Google Calendar Integration
Google Calendar syncing occurs automatically after a successful booking.
- To prevent slowing down the HTTP response, the calendar sync is triggered asynchronously.
- It utilizes `googleapis` and OAuth 2.0 to insert an event into the primary calendar.
- The `googleEventId` is returned and stored in the database, which allows for future updates or deletions if the appointment is rescheduled or cancelled.
