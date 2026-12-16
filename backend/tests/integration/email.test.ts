import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../../src/db';
import { processEmailQueue, sendEmail } from '../../src/services/email';
import { resetDb } from '../helpers';

// A fake Resend client, so delivery success and every kind of failure can be simulated.
const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('resend', () => ({ Resend: class { emails = { send }; } }));

const BODY_REMOVED = '[body removed after delivery]';
const ok = (id = 'msg_1') => ({ data: { id }, error: null });
const apiError = (statusCode: number, name = 'error', message = 'nope') => ({ data: null, error: { statusCode, name, message } });
const queue = (over: Record<string, unknown> = {}) =>
  prisma.emailQueue.create({ data: { to: 'patient@test.local', subject: 'Hello', text: 'Plain body', ...over } as any });
const row = (id: string) => prisma.emailQueue.findUniqueOrThrow({ where: { id } });
const backdate = (id: string, minutes: number) =>
  prisma.emailQueue.update({ where: { id }, data: { updatedAt: new Date(Date.now() - minutes * 60_000) } });

beforeEach(async () => {
  await resetDb();
  send.mockReset();
});
afterEach(() => { process.env.RESEND_API_KEY = ''; process.env.NODE_ENV = 'test'; });

describe('without a Resend key (development)', () => {
  beforeEach(() => { process.env.RESEND_API_KEY = ''; });

  it('"delivers" to the console and marks the email sent', async () => {
    const e = await queue();
    await processEmailQueue();
    expect(send).not.toHaveBeenCalled();
    expect((await row(e.id)).status).toBe('SENT');
  });

  it('removes the body once delivered, keeping only who/what/when', async () => {
    const e = await queue({ text: 'Reset link: https://example.test/secret-token', html: '<p>secret</p>' });
    await processEmailQueue();
    const after = await row(e.id);
    expect(after).toMatchObject({ status: 'SENT', text: BODY_REMOVED, html: null, to: 'patient@test.local', subject: 'Hello' });
    expect(after.sentAt).toBeInstanceOf(Date);
  });

  it('fails permanently in production instead of pretending to send', async () => {
    process.env.NODE_ENV = 'production';
    const e = await queue();
    await processEmailQueue();
    expect(await row(e.id)).toMatchObject({ status: 'FAILED', lastError: 'RESEND_API_KEY is not configured', text: 'Plain body' });
  });
});

describe('with a Resend key', () => {
  beforeEach(() => { process.env.RESEND_API_KEY = 're_test_key'; });

  it('sends through Resend, records the provider id and removes the body', async () => {
    send.mockResolvedValue(ok('msg_42'));
    const e = await queue();
    await processEmailQueue();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({ to: 'patient@test.local', subject: 'Hello', text: 'Plain body' });
    expect(await row(e.id)).toMatchObject({ status: 'SENT', providerId: 'msg_42', text: BODY_REMOVED, lastError: null });
  });

  it('adds an HTML version of the text, with HTML escaped', async () => {
    send.mockResolvedValue(ok());
    await queue({ text: 'Line one\nLine <b>two</b> & more' });
    await processEmailQueue();
    const html = send.mock.calls[0][0].html as string;
    expect(html).toContain('Line one<br>Line &lt;b&gt;two&lt;/b&gt; &amp; more');
    expect(html).not.toContain('<b>two</b>');
  });

  it('gives up straight away on errors a retry cannot fix (bad key, unverified domain, bad recipient)', async () => {
    for (const status of [400, 401, 403, 422]) {
      send.mockResolvedValueOnce(apiError(status, 'validation_error', 'API key is invalid'));
      const e = await queue();
      await processEmailQueue();
      expect(await row(e.id)).toMatchObject({ status: 'FAILED', retries: 1, lastError: 'validation_error: API key is invalid', text: 'Plain body' });
    }
  });

  it('keeps the email and retries later after a temporary error (429, 5xx, network)', async () => {
    for (const failure of [apiError(429, 'rate_limit_exceeded'), apiError(500, 'application_error'), apiError(503)]) {
      send.mockResolvedValueOnce(failure);
      const e = await queue();
      await processEmailQueue();
      expect(await row(e.id)).toMatchObject({ status: 'PENDING', retries: 1 });
    }
    send.mockRejectedValueOnce(new Error('socket hang up'));
    const net = await queue();
    await processEmailQueue();
    expect(await row(net.id)).toMatchObject({ status: 'PENDING', retries: 1, lastError: 'socket hang up' });
  });

  it('waits before retrying (back-off), then delivers on the next due attempt', async () => {
    send.mockResolvedValueOnce(apiError(500)).mockResolvedValue(ok('msg_retry'));
    const e = await queue();
    await processEmailQueue();
    expect(send).toHaveBeenCalledTimes(1);

    await processEmailQueue(); // immediately again: not due yet
    expect(send).toHaveBeenCalledTimes(1);

    await backdate(e.id, 3); // after the 2-minute back-off
    await processEmailQueue();
    expect(send).toHaveBeenCalledTimes(2);
    expect(await row(e.id)).toMatchObject({ status: 'SENT', providerId: 'msg_retry', lastError: null });
  });

  it('backs off longer after each failure (2, 4, 8, 16 minutes)', async () => {
    for (const [retries, waitMinutes] of [[1, 2], [2, 4], [3, 8], [4, 16]] as const) {
      send.mockReset();
      send.mockResolvedValue(ok());
      const e = await queue({ status: 'PENDING', retries });
      await backdate(e.id, waitMinutes - 0.5); // just short of the wait
      await processEmailQueue();
      expect(send).not.toHaveBeenCalled();
      await backdate(e.id, waitMinutes + 0.5); // just past it
      await processEmailQueue();
      expect(send).toHaveBeenCalledTimes(1);
    }
  });

  it('marks an email failed after the 5th failed attempt', async () => {
    send.mockResolvedValue(apiError(500, 'application_error', 'boom'));
    const e = await queue({ retries: 4 });
    await backdate(e.id, 20); // past the 16-minute back-off, so this attempt is due
    await processEmailQueue();
    expect(await row(e.id)).toMatchObject({ status: 'FAILED', retries: 5, lastError: 'application_error: boom' });
    send.mockClear();
    await processEmailQueue(); // a failed email is never sent again by the queue
    expect(send).not.toHaveBeenCalled();
  });

  it('truncates very long provider errors', async () => {
    send.mockResolvedValue(apiError(400, 'validation_error', 'x'.repeat(2000)));
    const e = await queue();
    await processEmailQueue();
    expect((await row(e.id)).lastError!.length).toBeLessThanOrEqual(500);
  });
});

describe('sendEmail (queueing)', () => {
  it('stores the email and delivers it in the background', async () => {
    process.env.RESEND_API_KEY = '';
    expect(await sendEmail('a@test.local', 'Subject', 'Body')).toBe(true);
    await vi.waitFor(async () => {
      const rows = await prisma.emailQueue.findMany();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ to: 'a@test.local', subject: 'Subject', status: 'SENT' });
    });
  });

  it('reports false when the email could not even be stored (so callers can tell the user)', async () => {
    const spy = vi.spyOn(prisma.emailQueue, 'create').mockRejectedValueOnce(new Error('db down'));
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await sendEmail('a@test.local', 'Subject', 'Body')).toBe(false);
    spy.mockRestore();
    quiet.mockRestore();
  });
});
