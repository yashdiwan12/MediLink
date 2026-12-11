# System Design: MediLink — Healthcare Appointment Manager

## Overview

MediLink is a multi-tenant healthcare scheduling platform built around three distinct user roles (Patient, Doctor, Admin), an AI triage engine, and a reliable asynchronous notification layer. This document details the critical architectural decisions governing slot management, conflict resolution, and notification resilience.

---

## 1. Double-Booking Prevention & Slot Hold Mechanism

### The Problem

In any concurrent booking system, a classic race condition exists: two patients can simultaneously query a slot as "available", both proceed to book it, and both writes succeed — resulting in a double-booked doctor. Standard read-then-write patterns are insufficient at scale.

### The Solution: Interactive Transaction + Row Lock

Rather than introducing an external lock store (e.g., Redis), this is solved at the database layer with a **Prisma Interactive Transaction** (`prisma.$transaction`) plus an explicit row lock. The lock matters: under PostgreSQL's default READ COMMITTED isolation, a transaction that only reads then writes can still race with another one.

When a booking request arrives (after input validation and the AI triage call, so no lock is held during the slow external call), the slot allocation runs as one atomic unit:

1. **Candidates** — Fetch doctors matching the AI-deduced specialization, dropping any on leave for the date, and keep only those whose working hours fully contain the slot (`startTime` to `startTime + slotDuration`).
2. **Lock** — `SELECT ... FOR UPDATE` on the candidate `DoctorProfile` rows (ordered by id to avoid deadlocks). Concurrent bookings for the same doctors queue behind this lock.
3. **Overlap Check** — Read the existing `SCHEDULED` appointments and compare by true interval overlap, not just identical start/end times.
4. **Assign & Write** — Pick the first doctor with no overlap, and insert the appointment, committing the slot claim and releasing the lock.

A second simultaneous request waits at step 2, then re-reads the schedule after the first commits, sees the slot as taken, and responds with `409 No doctors are available` instead of creating a conflicting record. No external coordination service is required.

---

## 2. Doctor Leave Conflict Handling

### The Problem

A doctor granted leave on a future date may already have multiple confirmed patient appointments. Simply recording the leave without resolving downstream conflicts creates silent scheduling failures.

### The Solution: Cascading Conflict Resolution

When an Admin marks a doctor on leave via `POST /api/admin/doctors/:profileId/leaves`, the system executes a three-phase conflict resolution workflow:

**Phase 1 — Identify:** Query all `SCHEDULED` appointments for that doctor on the leave date, eagerly loading patient contact details and associated Google Calendar event IDs.

**Phase 2 — Invalidate:** Perform a bulk `updateMany` in a single database round-trip, setting all affected appointments to `CANCELLED`.

**Phase 3 — Resolve Side-Effects:** For each affected appointment, two async side-effects are triggered without blocking the admin response:
- **Calendar Cleanup:** The doctor's stored OAuth refresh token is used to call the Google Calendar API and delete the associated event, keeping the doctor's schedule accurate in real time.
- **Patient Notification:** A cancellation email is enqueued in the `EmailQueue` table, informing the patient of the leave and directing them to rebook.

This ensures that the admin action is fast and transactional, while the expensive external calls (calendar API, email provider) are decoupled and handled reliably in the background.

---

## 3. Notification Failure Handling & Email Retry Queue

### The Problem

Sending emails synchronously within an HTTP request lifecycle creates two failure modes: (1) if the email provider is slow, the user's request hangs; (2) if the server crashes mid-send or the provider is unreachable, the email is silently lost with no mechanism to recover it.

### The Solution: Database-Backed Asynchronous Email Queue

Notifications are fully decoupled from the request/response cycle via a persistent **EmailQueue** backed by PostgreSQL.

**Enqueue Phase:** Any part of the system that needs to send an email (booking confirmation, post-visit summary, leave cancellation, medication reminder) calls `sendEmail()`, which simply inserts a `PENDING` record into the `EmailQueue` table. This is a fast database write that never blocks the user-facing response.

**Delivery Phase:** Right after a row is queued, a background pass delivers it through the **Resend** HTTP API (a single in-process worker, so rows are never sent twice). A `node-cron` sweep runs every minute to pick up anything left over and to retry failures. On success the record is marked `SENT` and the Resend message id is stored.

**Retry & Dead-letter Handling:** A failed email is retried after 2, 4, 8 and 16 minutes (`retries` counts attempts). After 5 failed attempts it is marked `FAILED` and excluded from future sweeps. Errors that retrying cannot fix (invalid API key, unverified domain, invalid recipient) skip the retries and are marked `FAILED` immediately. This prevents a single bad email address from clogging the queue.

**Observability:** The provider's error is saved in `lastError` on every failed attempt. Admins see sent/pending/failed counts and the recent problem emails on the dashboard, and can re-queue a failed email with one click. Booking, cancel and post-visit responses also report whether the email was queued, so failures are never silent.

**Crash Resilience:** Because the queue is persisted in PostgreSQL rather than held in memory, an unexpected server restart has zero impact on notification delivery. All `PENDING` emails are automatically picked up when the server comes back online.

A second cron job runs at 08:00 daily to sweep completed appointments with active medication schedules and enqueue personalized medication reminder emails for each patient.

---

## Architecture Summary

| Concern | Mechanism |
|---|---|
| Concurrent Slot Booking | Prisma `$transaction` + `SELECT ... FOR UPDATE` row lock + interval-overlap check |
| Leave Conflict Resolution | Cascading bulk cancel + async side-effects |
| Email Delivery | DB-backed `EmailQueue`, Resend API, backoff retries, errors stored per row |
| Email Retries | Increment-and-retry, max 3 attempts |
| Calendar Sync | Google Calendar API with per-doctor OAuth2 refresh tokens |
| LLM Failure | `try/catch` with graceful fallback defaults |
| Role Enforcement | JWT middleware + `authorizeRole()` per route |
