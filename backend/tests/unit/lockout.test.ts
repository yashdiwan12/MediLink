import { describe, expect, it } from 'vitest';
import { recordUnknownAccountFailure, unknownAccountLockedMs } from '../../src/services/loginLockout';
import { LOCKOUT_MS, MAX_LOGIN_ATTEMPTS } from '../../src/config';

// Unknown emails are tracked like real accounts so the responses cannot be told apart.
describe('lockout tracker for emails with no account', () => {
  const T0 = 1_000_000_000;

  it('counts failures and locks on the 5th', () => {
    const key = 'ghost1@example.com';
    for (let i = 1; i < MAX_LOGIN_ATTEMPTS; i++) {
      expect(recordUnknownAccountFailure(key, T0 + i)).toBe(i);
      expect(unknownAccountLockedMs(key, T0 + i)).toBe(0);
    }
    expect(recordUnknownAccountFailure(key, T0 + 10)).toBe(MAX_LOGIN_ATTEMPTS);
    expect(unknownAccountLockedMs(key, T0 + 10)).toBe(LOCKOUT_MS);
  });

  it('counts down the remaining lock time and then unlocks', () => {
    const key = 'ghost2@example.com';
    for (let i = 0; i < MAX_LOGIN_ATTEMPTS; i++) recordUnknownAccountFailure(key, T0);
    expect(unknownAccountLockedMs(key, T0 + 60_000)).toBe(LOCKOUT_MS - 60_000);
    expect(unknownAccountLockedMs(key, T0 + LOCKOUT_MS)).toBe(0);
  });

  it('starts counting afresh after a quiet period', () => {
    const key = 'ghost3@example.com';
    recordUnknownAccountFailure(key, T0);
    recordUnknownAccountFailure(key, T0 + 1);
    expect(recordUnknownAccountFailure(key, T0 + LOCKOUT_MS + 5)).toBe(1);
  });

  it('keeps different emails separate', () => {
    for (let i = 0; i < MAX_LOGIN_ATTEMPTS; i++) recordUnknownAccountFailure('a@x.com', T0);
    expect(unknownAccountLockedMs('b@x.com', T0)).toBe(0);
  });
});
