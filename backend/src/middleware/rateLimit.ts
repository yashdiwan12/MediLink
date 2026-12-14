import { Request, Response, NextFunction } from 'express';

interface RateLimitOptions {
  windowMs: number;
  max: number;
  // What to count requests by. Defaults to the client IP.
  key?: (req: Request) => string | undefined;
}

// Minimal in-memory fixed-window limiter. Counts are per server process, which is fine for a
// single instance; use a shared store (e.g. Redis) before running multiple instances.
export const rateLimit = ({ windowMs, max, key }: RateLimitOptions) => {
  const hits = new Map<string, { count: number; resetAt: number }>();

  // Drop expired entries so the map cannot grow without bound.
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
  }, windowMs).unref();

  return (req: Request, res: Response, next: NextFunction): void => {
    const id = key ? key(req) : req.ip;
    if (!id) return next();

    const now = Date.now();
    const entry = hits.get(id);
    if (!entry || entry.resetAt <= now) {
      hits.set(id, { count: 1, resetAt: now + windowMs });
      return next();
    }

    entry.count += 1;
    if (entry.count > max) {
      res.setHeader('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)));
      res.status(429).json({ error: 'Too many requests. Please try again later.' });
      return;
    }
    next();
  };
};
