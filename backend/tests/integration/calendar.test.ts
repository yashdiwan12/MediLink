import jwt from 'jsonwebtoken';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../../src/db';
import { FRONTEND_URL } from '../../src/config';
import { getOAuth2Client } from '../../src/services/calendar';
import { api, auth, createDoctor, loginToken, resetDb, signupPatient } from '../helpers';

// Google itself is faked: these tests cover OUR side of the OAuth flow (state signing, redirects, storage).
const { generateAuthUrl, getToken } = vi.hoisted(() => ({ generateAuthUrl: vi.fn(), getToken: vi.fn() }));
vi.mock('../../src/services/calendar', () => ({
  getOAuth2Client: vi.fn(() => ({ generateAuthUrl, getToken })),
  createCalendarEvent: vi.fn(async () => null),
  deleteCalendarEvent: vi.fn(async () => true),
}));

const dashboard = (qs: string) => `${FRONTEND_URL}/doctor?calendar=${qs}`;
const stateFor = (id: string, over: { purpose?: string; secret?: string; expiresIn?: any } = {}) =>
  jwt.sign({ id, purpose: over.purpose ?? 'google-calendar-oauth' }, over.secret ?? process.env.JWT_SECRET!, { expiresIn: over.expiresIn ?? '10m' });
const callback = (query: Record<string, string>) => api().get('/api/calendar/callback').query(query).redirects(0);
const tokenOf = async (userId: string) => (await prisma.doctorProfile.findUniqueOrThrow({ where: { userId } })).googleRefreshToken;

beforeEach(async () => {
  await resetDb();
  generateAuthUrl.mockReset().mockImplementation((opts: any) => `https://accounts.google.test/auth?state=${encodeURIComponent(opts.state)}`);
  getToken.mockReset();
  vi.mocked(getOAuth2Client).mockClear();
});

describe('GET /api/calendar/status', () => {
  it('says whether the doctor has connected Google Calendar', async () => {
    const doc = await createDoctor();
    const token = await loginToken(doc.email);
    expect((await api().get('/api/calendar/status').set(auth(token))).body).toEqual({ hasProfile: true, connected: false });
    await prisma.doctorProfile.update({ where: { userId: doc.id }, data: { googleRefreshToken: 'refresh-token' } });
    expect((await api().get('/api/calendar/status').set(auth(token))).body).toEqual({ hasProfile: true, connected: true });
  });

  it('never exposes the refresh token', async () => {
    const doc = await createDoctor();
    await prisma.doctorProfile.update({ where: { userId: doc.id }, data: { googleRefreshToken: 'super-secret-refresh' } });
    const res = await api().get('/api/calendar/status').set(auth(await loginToken(doc.email)));
    expect(JSON.stringify(res.body)).not.toContain('super-secret-refresh');
  });

  it('is for doctors only', async () => {
    const patient = await signupPatient();
    expect((await api().get('/api/calendar/status').set(auth(patient.token))).status).toBe(403);
    expect((await api().get('/api/calendar/status')).status).toBe(401);
  });
});

describe('GET /api/calendar/auth', () => {
  it('returns the Google consent URL, asking for offline access to calendar events only', async () => {
    const doc = await createDoctor();
    const res = await api().get('/api/calendar/auth').set(auth(await loginToken(doc.email)));
    expect(res.status).toBe(200);
    expect(res.body.url).toMatch(/^https:\/\/accounts\.google\.test\/auth\?state=/);
    expect(generateAuthUrl).toHaveBeenCalledWith(expect.objectContaining({
      access_type: 'offline',
      prompt: 'consent',
      scope: ['https://www.googleapis.com/auth/calendar.events'],
    }));
  });

  it('puts a signed, 10-minute, single-purpose token in `state` (not a bare user id)', async () => {
    const doc = await createDoctor();
    await api().get('/api/calendar/auth').set(auth(await loginToken(doc.email)));
    const state = generateAuthUrl.mock.calls[0][0].state as string;
    const payload = jwt.verify(state, process.env.JWT_SECRET!) as any;
    expect(payload).toMatchObject({ id: doc.id, purpose: 'google-calendar-oauth' });
    expect(payload.exp - payload.iat).toBe(600);
  });

  it('is for doctors only', async () => {
    const patient = await signupPatient();
    expect((await api().get('/api/calendar/auth').set(auth(patient.token))).status).toBe(403);
  });
});

describe('GET /api/calendar/callback', () => {
  it('stores the refresh token and sends the doctor back to their dashboard', async () => {
    const doc = await createDoctor();
    getToken.mockResolvedValue({ tokens: { refresh_token: 'new-refresh-token', access_token: 'a' } });
    const res = await callback({ code: 'auth-code', state: stateFor(doc.id) });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(dashboard('connected'));
    expect(getToken).toHaveBeenCalledWith('auth-code');
    expect(await tokenOf(doc.id)).toBe('new-refresh-token');
  });

  it('attaches the account only to the doctor named in the signed state', async () => {
    const a = await createDoctor({ name: 'Dr. A' });
    const b = await createDoctor({ name: 'Dr. B' });
    getToken.mockResolvedValue({ tokens: { refresh_token: 'token-for-a' } });
    await callback({ code: 'c', state: stateFor(a.id) });
    expect(await tokenOf(a.id)).toBe('token-for-a');
    expect(await tokenOf(b.id)).toBeNull();
  });

  it('reports a refusal at Google\'s consent screen', async () => {
    const res = await callback({ error: 'access_denied' });
    expect(res.headers.location).toBe(dashboard('error&reason=access_denied'));
  });

  it('reports missing parameters', async () => {
    const doc = await createDoctor();
    expect((await callback({ state: stateFor(doc.id) })).headers.location).toBe(dashboard('error&reason=missing_params'));
    expect((await callback({ code: 'c' })).headers.location).toBe(dashboard('error&reason=missing_params'));
    expect((await callback({})).headers.location).toBe(dashboard('error&reason=missing_params'));
  });

  it('rejects forged, expired and wrong-purpose state without calling Google or changing anything', async () => {
    const doc = await createDoctor();
    const login = await loginToken(doc.email); // an ordinary login token must not work as OAuth state
    const states = [
      'garbage',
      stateFor(doc.id, { secret: 'attacker-secret' }),
      stateFor(doc.id, { expiresIn: -5 }),
      stateFor(doc.id, { purpose: 'something-else' }),
      login,
    ];
    for (const state of states) {
      const res = await callback({ code: 'c', state });
      expect(res.headers.location).toBe(dashboard('error&reason=invalid_state'));
    }
    expect(getToken).not.toHaveBeenCalled();
    expect(await tokenOf(doc.id)).toBeNull();
  });

  it('explains when Google gives no refresh token (the account was already connected before)', async () => {
    const doc = await createDoctor();
    getToken.mockResolvedValue({ tokens: { access_token: 'only-access' } });
    const res = await callback({ code: 'c', state: stateFor(doc.id) });
    expect(res.headers.location).toBe(dashboard('error&reason=no_refresh_token'));
    expect(await tokenOf(doc.id)).toBeNull();
  });

  it('reports a failed code exchange', async () => {
    const doc = await createDoctor();
    getToken.mockRejectedValue(new Error('invalid_grant'));
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await callback({ code: 'bad', state: stateFor(doc.id) });
    quiet.mockRestore();
    expect(res.headers.location).toBe(dashboard('error&reason=token_exchange_failed'));
  });

  it('reports a doctor who has no profile yet', async () => {
    const user = await prisma.user.create({ data: { email: 'noprofile@test.local', password: 'x', role: 'DOCTOR', name: 'No Profile' } });
    getToken.mockResolvedValue({ tokens: { refresh_token: 'rt' } });
    const res = await callback({ code: 'c', state: stateFor(user.id) });
    expect(res.headers.location).toBe(dashboard('error&reason=no_profile'));
  });
});

describe('DELETE /api/calendar/disconnect', () => {
  it('forgets the refresh token', async () => {
    const doc = await createDoctor();
    await prisma.doctorProfile.update({ where: { userId: doc.id }, data: { googleRefreshToken: 'rt' } });
    const res = await api().delete('/api/calendar/disconnect').set(auth(await loginToken(doc.email)));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ connected: false });
    expect(await tokenOf(doc.id)).toBeNull();
  });

  it('only affects the signed-in doctor', async () => {
    const a = await createDoctor({ name: 'Dr. A' });
    const b = await createDoctor({ name: 'Dr. B' });
    await prisma.doctorProfile.updateMany({ data: { googleRefreshToken: 'rt' } });
    await api().delete('/api/calendar/disconnect').set(auth(await loginToken(a.email)));
    expect(await tokenOf(a.id)).toBeNull();
    expect(await tokenOf(b.id)).toBe('rt');
  });

  it('is for doctors only', async () => {
    const patient = await signupPatient();
    expect((await api().delete('/api/calendar/disconnect').set(auth(patient.token))).status).toBe(403);
  });
});
