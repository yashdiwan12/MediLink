import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { rateLimit } from '../../src/middleware/rateLimit';

const makeApp = (max: number, key?: (req: express.Request) => string | undefined) => {
  const app = express();
  app.use(express.json());
  app.post('/x', rateLimit({ windowMs: 60_000, max, key }), (_req, res) => res.json({ ok: true }));
  return app;
};

describe('rateLimit middleware', () => {
  it('allows up to the limit, then answers 429 with Retry-After', async () => {
    const app = makeApp(2);
    expect((await request(app).post('/x')).status).toBe(200);
    expect((await request(app).post('/x')).status).toBe(200);
    const blocked = await request(app).post('/x');
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect(blocked.body.error).toMatch(/too many/i);
  });

  it('can count by something other than the IP (e.g. the email in the body)', async () => {
    const app = makeApp(1, (req) => req.body?.email);
    expect((await request(app).post('/x').send({ email: 'a@x.com' })).status).toBe(200);
    expect((await request(app).post('/x').send({ email: 'a@x.com' })).status).toBe(429);
    expect((await request(app).post('/x').send({ email: 'b@x.com' })).status).toBe(200);
  });

  it('does not limit requests that have no key', async () => {
    const app = makeApp(1, () => undefined);
    for (let i = 0; i < 3; i++) expect((await request(app).post('/x')).status).toBe(200);
  });
});
