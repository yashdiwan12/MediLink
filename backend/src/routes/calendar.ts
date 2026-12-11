import express from 'express';
import jwt from 'jsonwebtoken';
import { prisma } from '../db';
import { authenticate, authorizeRole } from '../middleware/auth';
import { getOAuth2Client } from '../services/calendar';
import { FRONTEND_URL, getJwtSecret } from '../config';

const router = express.Router();

const STATE_PURPOSE = 'google-calendar-oauth';

const frontendRedirect = (result: 'connected' | 'error', reason?: string) =>
  `${FRONTEND_URL}/doctor?calendar=${result}${reason ? `&reason=${encodeURIComponent(reason)}` : ''}`;

// Whether the logged-in doctor has connected Google Calendar
router.get('/status', authenticate, authorizeRole(['DOCTOR']), async (req, res) => {
  try {
    const profile = await prisma.doctorProfile.findUnique({
      where: { userId: req.user!.id },
      select: { googleRefreshToken: true },
    });
    res.status(200).json({ hasProfile: !!profile, connected: !!profile?.googleRefreshToken });
  } catch (error) {
    console.error('Calendar status error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Generate URL for doctor to authenticate with Google
router.get('/auth', authenticate, authorizeRole(['DOCTOR']), (req, res) => {
  const oauth2Client = getOAuth2Client();
  // The state is a short-lived signed token (not a bare user id) so the callback cannot be
  // forged to attach someone else's Google account to another doctor's profile.
  const state = jwt.sign({ id: req.user!.id, purpose: STATE_PURPOSE }, getJwtSecret(), { expiresIn: '10m' });
  const url = oauth2Client.generateAuthUrl({
    access_type: 'offline', // Required to receive a refresh token
    prompt: 'consent',
    scope: ['https://www.googleapis.com/auth/calendar.events'],
    state,
  });
  res.status(200).json({ url });
});

// Callback for Google to redirect to with authorization code
router.get('/callback', async (req, res) => {
  const { code, state, error: googleError } = req.query;

  if (googleError) {
    return res.redirect(frontendRedirect('error', 'access_denied'));
  }
  if (typeof code !== 'string' || typeof state !== 'string') {
    return res.redirect(frontendRedirect('error', 'missing_params'));
  }

  let doctorUserId: string;
  try {
    const payload = jwt.verify(state, getJwtSecret()) as { id?: string; purpose?: string };
    if (payload.purpose !== STATE_PURPOSE || !payload.id) throw new Error('Wrong token purpose');
    doctorUserId = payload.id;
  } catch {
    return res.redirect(frontendRedirect('error', 'invalid_state'));
  }

  try {
    const oauth2Client = getOAuth2Client();
    const { tokens } = await oauth2Client.getToken(code);

    if (!tokens.refresh_token) {
      return res.redirect(frontendRedirect('error', 'no_refresh_token'));
    }

    const profile = await prisma.doctorProfile.findUnique({ where: { userId: doctorUserId } });
    if (!profile) {
      return res.redirect(frontendRedirect('error', 'no_profile'));
    }

    await prisma.doctorProfile.update({
      where: { userId: doctorUserId },
      data: { googleRefreshToken: tokens.refresh_token },
    });
    res.redirect(frontendRedirect('connected'));
  } catch (error) {
    console.error('Google OAuth Callback Error:', error);
    res.redirect(frontendRedirect('error', 'token_exchange_failed'));
  }
});

// Disconnect Google Calendar
router.delete('/disconnect', authenticate, authorizeRole(['DOCTOR']), async (req, res) => {
  try {
    await prisma.doctorProfile.updateMany({
      where: { userId: req.user!.id },
      data: { googleRefreshToken: null },
    });
    res.status(200).json({ connected: false });
  } catch (error) {
    console.error('Calendar disconnect error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
