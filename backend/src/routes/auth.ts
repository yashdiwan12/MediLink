import express from 'express';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { prisma } from '../db';
import { Role } from '@prisma/client';
import { getJwtSecret } from '../config';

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
router.post('/login', async (req, res) => {
  const { email, password } = req.body ?? {};

  if (typeof email !== 'string' || typeof password !== 'string') {
    return res.status(400).json({ error: 'Invalid email or password' });
  }

  try {
    // Case-insensitive so accounts created before emails were normalised still work.
    const user = await prisma.user.findFirst({
      where: { email: { equals: email.trim(), mode: 'insensitive' } },
    });

    if (!user) {
      return res.status(400).json({ error: 'Invalid email or password' });
    }

    const isValidPassword = await bcrypt.compare(password, user.password);

    if (!isValidPassword) {
      return res.status(400).json({ error: 'Invalid email or password' });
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

export default router;
