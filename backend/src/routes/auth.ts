import express from 'express';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { prisma } from '../db';
import { Role } from '@prisma/client';
import crypto from 'crypto';
import { FRONTEND_URL, LOCKOUT_MS, MAX_LOGIN_ATTEMPTS, getJwtSecret } from '../config';
import { recordUnknownAccountFailure, unknownAccountLockedMs } from '../services/loginLockout';
import { sendEmail } from '../services/email';
import { rateLimit } from '../middleware/rateLimit';

const router = express.Router();

// Roles anyone may register as. ADMIN accounts are never self-service; they are
// created by the seed script (see src/seed.ts).
const SELF_SIGNUP_ROLES: Role[] = [Role.PATIENT, Role.DOCTOR];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 8;

// Signup endpoint
router.post('/signup', async (req, res) => {
  const { email, password, name, role } = req.body ?? {};

  if (typeof email !== 'string' || !EMAIL_RE.test(email.trim())) {
    return res.status(400).json({ error: 'A valid email is required' });
  }
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    return res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` });
  }
  if (typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'Name is required' });
  }
  if (!Object.values(Role).includes(role)) {
    return res.status(400).json({ error: 'Invalid role provided' });
  }
  if (!SELF_SIGNUP_ROLES.includes(role)) {
    return res.status(403).json({ error: 'Administrator accounts cannot be created through signup' });
  }

  const normalizedEmail = email.trim().toLowerCase();

  try {
    const existingUser = await prisma.user.findFirst({
      where: { email: { equals: normalizedEmail, mode: 'insensitive' } },
    });
    if (existingUser) {
      return res.status(400).json({ error: 'Email already in use' });
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    const newUser = await prisma.user.create({
      data: {
        email: normalizedEmail,
        password: hashedPassword,
        name: name.trim(),
        role: role as Role,
      },
    });

    const token = jwt.sign({ id: newUser.id, role: newUser.role, email: newUser.email }, getJwtSecret(), {
      expiresIn: '7d',
    });

    return res.status(201).json({ user: { id: newUser.id, email: newUser.email, name: newUser.name, role: newUser.role }, token });
  } catch (error) {
    console.error('Signup Error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// Login endpoint
// Wrong passwords are counted per account: MAX_LOGIN_ATTEMPTS failures within LOCKOUT_MS lock it for
// LOCKOUT_MS, or until the password is reset. A locked account rejects even the right password.
// Emails with no account are counted and locked the same way, so responses never reveal who is registered.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10); // keeps unknown-email timing close to a real check

const lockedResponse = (res: express.Response, remainingMs: number) => {
  const seconds = Math.ceil(remainingMs / 1000);
  res.setHeader('Retry-After', String(seconds));
  return res.status(429).json({
    error: `Too many failed sign-in attempts. This account is locked for about ${Math.ceil(seconds / 60)} more minute(s). Reset your password to unlock it now.`,
    locked: true,
    retryAfterSeconds: seconds,
  });
};

router.post('/login', async (req, res) => {
  const { email, password } = req.body ?? {};

  if (typeof email !== 'string' || typeof password !== 'string') {
    return res.status(400).json({ error: 'Invalid email or password' });
  }

  try {
    const now = Date.now();
    const key = email.trim().toLowerCase();
    // Case-insensitive so accounts created before emails were normalised still work.
    const user = await prisma.user.findFirst({
      where: { email: { equals: email.trim(), mode: 'insensitive' } },
    });

    // Locked: refuse before even looking at the password.
    const lockedMs = user ? (user.lockedUntil ? user.lockedUntil.getTime() - now : 0) : unknownAccountLockedMs(key, now);
    if (lockedMs > 0) return lockedResponse(res, lockedMs);

    const isValidPassword = await bcrypt.compare(password, user ? user.password : DUMMY_HASH);

    if (!user || !isValidPassword) {
      let failed: number;
      if (user) {
        // The count starts over after a quiet LOCKOUT_MS (this also covers an expired lock).
        const stale = !user.lastFailedLoginAt || now - user.lastFailedLoginAt.getTime() >= LOCKOUT_MS;
        const updated = await prisma.user.update({
          where: { id: user.id },
          data: {
            failedLoginAttempts: stale ? 1 : { increment: 1 },
            lastFailedLoginAt: new Date(now),
            lockedUntil: null,
          },
          select: { failedLoginAttempts: true },
        });
        failed = updated.failedLoginAttempts;
        if (failed >= MAX_LOGIN_ATTEMPTS) {
          await prisma.user.update({ where: { id: user.id }, data: { lockedUntil: new Date(now + LOCKOUT_MS) } });
        }
      } else {
        failed = recordUnknownAccountFailure(key, now);
      }

      if (failed >= MAX_LOGIN_ATTEMPTS) return lockedResponse(res, LOCKOUT_MS);
      return res.status(400).json({ error: 'Invalid email or password', attemptsRemaining: MAX_LOGIN_ATTEMPTS - failed });
    }

    if (user.failedLoginAttempts > 0 || user.lockedUntil) {
      await prisma.user.update({
        where: { id: user.id },
        data: { failedLoginAttempts: 0, lastFailedLoginAt: null, lockedUntil: null },
      });
    }

    const token = jwt.sign({ id: user.id, role: user.role, email: user.email }, getJwtSecret(), {
      expiresIn: '7d',
    });

    return res.status(200).json({ user: { id: user.id, email: user.email, name: user.name, role: user.role }, token });
  } catch (error) {
    console.error('Login Error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// ---- Password reset ----
// Reset links carry a signed, 30-minute token. It is bound to a fingerprint of the current
// password hash, so it stops working as soon as the password changes (single use) and needs no
// extra database table. It is signed with a derived secret so it can never be used as a login token.
const RESET_TOKEN_TTL = '30m';
const resetSecret = () => `${getJwtSecret()}:password-reset`;
const passwordFingerprint = (hash: string) => crypto.createHash('sha256').update(hash).digest('hex').slice(0, 32);

const RESET_WINDOW_MS = 15 * 60 * 1000;
const emailKey = (req: express.Request) =>
  typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : undefined;

router.post(
  '/forgot-password',
  rateLimit({ windowMs: RESET_WINDOW_MS, max: 10 }),                 // per IP
  rateLimit({ windowMs: RESET_WINDOW_MS, max: 3, key: emailKey }),   // per address, so one inbox can't be flooded
  async (req, res) => {
    const { email } = req.body ?? {};
    if (typeof email !== 'string' || !EMAIL_RE.test(email.trim())) {
      return res.status(400).json({ error: 'A valid email is required' });
    }

    // Same answer whether or not the account exists, so this cannot be used to discover accounts.
    const response = { message: 'If an account exists for that email, a password reset link has been sent.' };

    try {
      const user = await prisma.user.findFirst({ where: { email: { equals: email.trim(), mode: 'insensitive' } } });
      if (user) {
        const token = jwt.sign({ id: user.id, pf: passwordFingerprint(user.password) }, resetSecret(), { expiresIn: RESET_TOKEN_TTL });
        const link = `${FRONTEND_URL}/reset-password?token=${encodeURIComponent(token)}`;
        await sendEmail(
          user.email,
          'Reset your MediLink password',
          `Hello ${user.name},\n\nWe received a request to reset your MediLink password. Use the link below within 30 minutes:\n\n${link}\n\nIf you did not ask for this, you can ignore this email; your password will not change.`
        );
      }
    } catch (error) {
      console.error('Forgot password error:', error);
    }
    return res.status(200).json(response);
  }
);

router.post('/reset-password', rateLimit({ windowMs: RESET_WINDOW_MS, max: 10 }), async (req, res) => {
  const { token, password } = req.body ?? {};
  const invalid = { error: 'This reset link is invalid or has expired. Please request a new one.' };

  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    return res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` });
  }
  if (typeof token !== 'string') return res.status(400).json(invalid);

  let payload: { id?: string; pf?: string };
  try {
    payload = jwt.verify(token, resetSecret()) as { id?: string; pf?: string };
  } catch {
    return res.status(400).json(invalid);
  }

  try {
    const user = payload.id ? await prisma.user.findUnique({ where: { id: payload.id } }) : null;
    // A changed password changes the fingerprint, which invalidates the link after first use.
    if (!user || !payload.pf || passwordFingerprint(user.password) !== payload.pf) {
      return res.status(400).json(invalid);
    }

    // A reset also clears any sign-in lockout, so the user can get straight back in.
    await prisma.user.update({
      where: { id: user.id },
      data: { password: await bcrypt.hash(password, 10), failedLoginAttempts: 0, lastFailedLoginAt: null, lockedUntil: null },
    });
    await sendEmail(
      user.email,
      'Your MediLink password was changed',
      `Hello ${user.name},\n\nYour MediLink password was just changed. If this wasn't you, please contact the administrator immediately.`
    );
    return res.status(200).json({ message: 'Password updated. You can now sign in.' });
  } catch (error) {
    console.error('Reset password error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
