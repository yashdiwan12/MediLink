import { LOCKOUT_MS, MAX_LOGIN_ATTEMPTS } from '../config';

// Failed sign-ins for emails that have no account. They are counted and locked exactly like real
// accounts, so the "attempts left" and "locked" answers cannot be used to find out which emails
// are registered. Kept in memory (it is only a disguise), real accounts are tracked in the database.
interface Attempt { failed: number; lastFailedAt: number; lockedUntil: number }

const MAX_TRACKED = 10_000;
const unknown = new Map<string, Attempt>();

setInterval(() => {
  const now = Date.now();
  for (const [key, a] of unknown) if (now - a.lastFailedAt >= LOCKOUT_MS) unknown.delete(key);
}, LOCKOUT_MS).unref();

export const unknownAccountLockedMs = (key: string, now: number): number => {
  const a = unknown.get(key);
  return a && a.lockedUntil > now ? a.lockedUntil - now : 0;
};

// Records a failed attempt and returns how many failures are now counted.
export const recordUnknownAccountFailure = (key: string, now: number): number => {
  const prev = unknown.get(key);
  const fresh = !prev || now - prev.lastFailedAt >= LOCKOUT_MS;
  const failed = fresh ? 1 : prev.failed + 1;
  unknown.delete(key); // re-insert so the oldest entries are at the front when trimming
  unknown.set(key, { failed, lastFailedAt: now, lockedUntil: failed >= MAX_LOGIN_ATTEMPTS ? now + LOCKOUT_MS : 0 });
  if (unknown.size > MAX_TRACKED) unknown.delete(unknown.keys().next().value as string);
  return failed;
};
