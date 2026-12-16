import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../../src/db';
import { LOCKOUT_MS, MAX_LOGIN_ATTEMPTS } from '../../src/config';
import { PASSWORD, api, createAdmin, createDoctor, resetDb, signupPatient } from '../helpers';

beforeEach(async () => { await resetDb(); });

const login = (email: string, password = PASSWORD) => api().post('/api/auth/login').send({ email, password });
const wrong = (email: string) => login(email, 'definitely-wrong');
const userRow = (email: string) => prisma.user.findFirstOrThrow({ where: { email } });

// A reset link is a JWT signed with a derived secret and bound to the current password hash.
const resetTokenFor = async (email: string, opts: { secret?: string; expiresIn?: any } = {}) => {
  const user = await userRow(email);
  const pf = crypto.createHash('sha256').update(user.password).digest('hex').slice(0, 32);
  return jwt.sign({ id: user.id, pf }, opts.secret ?? `${process.env.JWT_SECRET}:password-reset`, { expiresIn: opts.expiresIn ?? '30m' });
};

describe('POST /api/auth/signup', () => {
  const body = (over: Record<string, unknown> = {}) => ({ email: 'new@test.local', password: 'Longenough1', name: 'New User', role: 'PATIENT', ...over });

  it('creates a patient or doctor account and returns a token', async () => {
    for (const role of ['PATIENT', 'DOCTOR']) {
      const res = await api().post('/api/auth/signup').send(body({ email: `${role}@test.local`, role }));
      expect(res.status).toBe(201);
      expect(res.body.user).toMatchObject({ email: `${role.toLowerCase()}@test.local`, role });
      expect(res.body.token).toBeTruthy();
      expect(res.body.user.password).toBeUndefined();
    }
  });

  it('never lets anyone sign up as ADMIN', async () => {
    const res = await api().post('/api/auth/signup').send(body({ role: 'ADMIN' }));
    expect(res.status).toBe(403);
    expect(await prisma.user.count()).toBe(0);
  });

  it('validates email, password length, name and role', async () => {
    expect((await api().post('/api/auth/signup').send(body({ email: 'not-an-email' }))).status).toBe(400);
    expect((await api().post('/api/auth/signup').send(body({ password: 'short' }))).status).toBe(400);
    expect((await api().post('/api/auth/signup').send(body({ name: '   ' }))).status).toBe(400);
    expect((await api().post('/api/auth/signup').send(body({ role: 'WIZARD' }))).status).toBe(400);
    expect((await api().post('/api/auth/signup').send({})).status).toBe(400);
  });

  it('stores emails lower-cased and rejects duplicates regardless of case', async () => {
    expect((await api().post('/api/auth/signup').send(body({ email: 'Mixed.Case@Test.Local' }))).status).toBe(201);
    expect((await userRow('mixed.case@test.local')).email).toBe('mixed.case@test.local');
    const dup = await api().post('/api/auth/signup').send(body({ email: 'MIXED.CASE@test.local' }));
    expect(dup.status).toBe(400);
    expect(dup.body.error).toMatch(/already in use/i);
  });

  it('hashes the password', async () => {
    await api().post('/api/auth/signup').send(body());
    const row = await userRow('new@test.local');
    expect(row.password).not.toBe('Longenough1');
    expect(row.password).toMatch(/^\$2[aby]\$/);
  });
});

describe('POST /api/auth/login', () => {
  it('signs in with the right password, in any email case', async () => {
    const { email } = await signupPatient();
    const res = await login(email.toUpperCase());
    expect(res.status).toBe(200);
    expect(res.body.token).toBeTruthy();
    expect(res.body.user).toMatchObject({ email, role: 'PATIENT' });
  });

  it('answers a wrong password and an unknown email with the same message', async () => {
    const { email } = await signupPatient();
    const a = await wrong(email);
    const b = await wrong('nobody@test.local');
    expect(a.status).toBe(400);
    expect(b.status).toBe(400);
    expect(a.body.error).toBe(b.body.error);
  });

  it('rejects malformed input', async () => {
    expect((await api().post('/api/auth/login').send({ email: 123, password: 'x' })).status).toBe(400);
    expect((await api().post('/api/auth/login').send({})).status).toBe(400);
  });

  it('issues tokens that protected routes accept, and rejects missing or forged ones', async () => {
    const { token } = await signupPatient();
    expect((await api().get('/api/patient/appointments').set('Authorization', `Bearer ${token}`)).status).toBe(200);
    expect((await api().get('/api/patient/appointments')).status).toBe(401);
    expect((await api().get('/api/patient/appointments').set('Authorization', 'Bearer not.a.token')).status).toBe(401);
    const forged = jwt.sign({ id: 'x', role: 'ADMIN', email: 'a@b.c' }, 'some-other-secret');
    expect((await api().get('/api/admin/doctors').set('Authorization', `Bearer ${forged}`)).status).toBe(401);
  });

  it('keeps roles apart: a patient cannot use doctor or admin routes', async () => {
    const { token } = await signupPatient();
    expect((await api().get('/api/doctor/appointments').set('Authorization', `Bearer ${token}`)).status).toBe(403);
    expect((await api().get('/api/admin/doctors').set('Authorization', `Bearer ${token}`)).status).toBe(403);
  });
});

describe('sign-in lockout', () => {
  it(`counts down ${MAX_LOGIN_ATTEMPTS - 1} warnings, then locks on attempt ${MAX_LOGIN_ATTEMPTS}`, async () => {
    const { email } = await signupPatient();
    const left: number[] = [];
    for (let i = 1; i < MAX_LOGIN_ATTEMPTS; i++) {
      const res = await wrong(email);
      expect(res.status).toBe(400);
      left.push(res.body.attemptsRemaining);
    }
    expect(left).toEqual([4, 3, 2, 1]);

    const locked = await wrong(email);
    expect(locked.status).toBe(429);
    expect(locked.body.locked).toBe(true);
    expect(locked.body.retryAfterSeconds).toBeGreaterThan(LOCKOUT_MS / 1000 - 5);
    expect(Number(locked.headers['retry-after'])).toBeGreaterThan(LOCKOUT_MS / 1000 - 5);
  });

  it('refuses even the correct password while locked, for any email casing', async () => {
    const { email } = await signupPatient();
    for (let i = 0; i < MAX_LOGIN_ATTEMPTS; i++) await wrong(email);
    const res = await login(email);
    expect(res.status).toBe(429);
    expect(res.body.token).toBeUndefined();
    expect((await login(email.toUpperCase())).status).toBe(429);
  });

  it('does not affect other accounts', async () => {
    const a = await signupPatient('A');
    const b = await signupPatient('B');
    for (let i = 0; i < MAX_LOGIN_ATTEMPTS; i++) await wrong(a.email);
    expect((await login(b.email)).status).toBe(200);
  });

  it('unlocks by itself once the lock has expired, and then counts from zero', async () => {
    const { email } = await signupPatient();
    for (let i = 0; i < MAX_LOGIN_ATTEMPTS; i++) await wrong(email);
    const past = new Date(Date.now() - LOCKOUT_MS - 1000);
    await prisma.user.update({ where: { id: (await userRow(email)).id }, data: { lockedUntil: new Date(Date.now() - 1000), lastFailedLoginAt: past } });
    const res = await wrong(email);
    expect(res.status).toBe(400);
    expect(res.body.attemptsRemaining).toBe(MAX_LOGIN_ATTEMPTS - 1);
  });

  it('lets the correct password back in after expiry and clears the counters', async () => {
    const { email } = await signupPatient();
    for (let i = 0; i < MAX_LOGIN_ATTEMPTS; i++) await wrong(email);
    await prisma.user.update({ where: { id: (await userRow(email)).id }, data: { lockedUntil: new Date(Date.now() - 1000), lastFailedLoginAt: new Date(Date.now() - LOCKOUT_MS - 1000) } });
    expect((await login(email)).status).toBe(200);
    expect(await userRow(email)).toMatchObject({ failedLoginAttempts: 0, lockedUntil: null, lastFailedLoginAt: null });
  });

  it('resets the count after a successful sign-in', async () => {
    const { email } = await signupPatient();
    await wrong(email); await wrong(email); await wrong(email);
    expect((await login(email)).status).toBe(200);
    expect((await wrong(email)).body.attemptsRemaining).toBe(MAX_LOGIN_ATTEMPTS - 1);
  });

  it('forgets old failures after a quiet period', async () => {
    const { email } = await signupPatient();
    await wrong(email); await wrong(email);
    await prisma.user.update({ where: { id: (await userRow(email)).id }, data: { lastFailedLoginAt: new Date(Date.now() - LOCKOUT_MS - 1000) } });
    expect((await wrong(email)).body.attemptsRemaining).toBe(MAX_LOGIN_ATTEMPTS - 1);
  });

  it('treats unknown emails exactly like real ones, so accounts cannot be discovered', async () => {
    const ghost = 'ghost@test.local';
    const seen: unknown[] = [];
    for (let i = 1; i < MAX_LOGIN_ATTEMPTS; i++) {
      const res = await wrong(ghost);
      seen.push([res.status, res.body.attemptsRemaining]);
    }
    expect(seen).toEqual([[400, 4], [400, 3], [400, 2], [400, 1]]);
    const locked = await wrong(ghost);
    expect(locked.status).toBe(429);
    expect(locked.body.locked).toBe(true);
    expect((await login(ghost)).status).toBe(429);
  });

  it('also protects admin accounts', async () => {
    const admin = await createAdmin();
    for (let i = 0; i < MAX_LOGIN_ATTEMPTS; i++) await wrong(admin.email);
    expect((await login(admin.email)).status).toBe(429);
  });

  it('keeps "forgot password" available to a locked account, and a reset unlocks it immediately', async () => {
    const { email } = await signupPatient();
    for (let i = 0; i < MAX_LOGIN_ATTEMPTS; i++) await wrong(email);
    expect((await login(email)).status).toBe(429);

    expect((await api().post('/api/auth/forgot-password').send({ email })).status).toBe(200);

    const reset = await api().post('/api/auth/reset-password').send({ token: await resetTokenFor(email), password: 'Brand#New-Pass9' });
    expect(reset.status).toBe(200);
    expect(await userRow(email)).toMatchObject({ failedLoginAttempts: 0, lockedUntil: null, lastFailedLoginAt: null });
    expect((await login(email, 'Brand#New-Pass9')).status).toBe(200);
    expect((await login(email, PASSWORD)).status).toBe(400); // the old password is gone
  });
});

describe('password reset', () => {
  it('answers the same whether or not the account exists, and only emails real accounts', async () => {
    const { email } = await signupPatient();
    const known = await api().post('/api/auth/forgot-password').send({ email });
    const unknown = await api().post('/api/auth/forgot-password').send({ email: 'nobody@test.local' });
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(known.body).toEqual(unknown.body);
    const mails = await prisma.emailQueue.findMany({ where: { subject: 'Reset your MediLink password' } });
    expect(mails.map((m) => m.to)).toEqual([email]);
  });

  it('rejects an invalid email address', async () => {
    expect((await api().post('/api/auth/forgot-password').send({ email: 'nope' })).status).toBe(400);
  });

  it('limits reset emails to 3 per address per window, so an inbox cannot be flooded', async () => {
    const { email } = await signupPatient();
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push((await api().post('/api/auth/forgot-password').send({ email })).status);
    expect(statuses).toEqual([200, 200, 200, 429]);
  });

  it('changes the password with a valid link, and the link works only once', async () => {
    const { email } = await signupPatient();
    const token = await resetTokenFor(email);
    const ok = await api().post('/api/auth/reset-password').send({ token, password: 'Brand#New-Pass9' });
    expect(ok.status).toBe(200);
    expect((await login(email, 'Brand#New-Pass9')).status).toBe(200);

    const again = await api().post('/api/auth/reset-password').send({ token, password: 'Another#Pass-77' });
    expect(again.status).toBe(400);
    expect(again.body.error).toMatch(/invalid or has expired/i);
  });

  it('tells the owner their password was changed', async () => {
    const { email } = await signupPatient();
    await api().post('/api/auth/reset-password').send({ token: await resetTokenFor(email), password: 'Brand#New-Pass9' });
    const mails = await prisma.emailQueue.findMany({ where: { subject: 'Your MediLink password was changed', to: email } });
    expect(mails).toHaveLength(1);
  });

  it('rejects expired, wrongly-signed, login and missing tokens', async () => {
    const { email } = await signupPatient();
    const expired = await resetTokenFor(email, { expiresIn: -10 });
    const wrongSecret = await resetTokenFor(email, { secret: 'someone-elses-secret' });
    const loginToken = (await login(email)).body.token; // a normal login token must not work as a reset link
    for (const token of [expired, wrongSecret, loginToken, 'garbage']) {
      expect((await api().post('/api/auth/reset-password').send({ token, password: 'Brand#New-Pass9' })).status).toBe(400);
    }
    expect((await api().post('/api/auth/reset-password').send({ password: 'Brand#New-Pass9' })).status).toBe(400);
  });

  it('enforces the minimum password length', async () => {
    const { email } = await signupPatient();
    const res = await api().post('/api/auth/reset-password').send({ token: await resetTokenFor(email), password: 'short' });
    expect(res.status).toBe(400);
    expect((await login(email)).status).toBe(200); // password unchanged
  });
});

describe('health and warm-up (and doctor sign-in)', () => {
  it('reports the API as running', async () => {
    const res = await api().get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  it('wakes the database and reports it, without needing a login', async () => {
    const res = await api().get('/api/warmup');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, db: true });
  });

  it('lets doctor accounts sign in too', async () => {
    const doc = await createDoctor();
    expect((await login(doc.email)).body.user.role).toBe('DOCTOR');
  });
});
