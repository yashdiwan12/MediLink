import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import api from '../src/api';
import Login from '../src/pages/Login';
import en from '../src/i18n/en';
import hi from '../src/i18n/hi';
import { renderPage } from './helpers';

vi.mock('../src/api', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn() } }));

const rejection = (status, data) => Object.assign(new Error('request failed'), { response: { status, data } });
const attemptsLeft = (count) => rejection(400, { error: 'Invalid email or password', attemptsRemaining: count });
const locked = (retryAfterSeconds = 900) => rejection(429, { error: 'Too many failed sign-in attempts...', locked: true, retryAfterSeconds });

const fillAndSubmit = async (email = 'pat@test.local', password = 'secret-123') => {
  fireEvent.change(document.getElementById('email'), { target: { value: email } });
  fireEvent.change(document.getElementById('password'), { target: { value: password } });
  await act(async () => { fireEvent.submit(document.querySelector('form')); });
};
const errorBox = () => document.querySelector('.bg-error-container');

beforeEach(() => {
  api.get.mockResolvedValue({ data: { ok: true, db: true } });
});

describe('opening the page', () => {
  it('wakes the server and database straight away', () => {
    renderPage(<Login />);
    expect(api.get).toHaveBeenCalledWith('/warmup', { timeout: 60000 });
  });

  it('works even when the wake-up call fails', () => {
    api.get.mockRejectedValue(new Error('server asleep'));
    renderPage(<Login />);
    expect(screen.getByRole('button', { name: en['login.signIn'] })).toBeEnabled();
  });

  it('links to the password reset page', () => {
    renderPage(<Login />);
    expect(screen.getByRole('link', { name: en['login.forgot'] })).toHaveAttribute('href', '/forgot-password');
  });

  it('can show and hide the password', () => {
    renderPage(<Login />);
    const input = document.getElementById('password');
    expect(input).toHaveAttribute('type', 'password');
    fireEvent.click(input.parentElement.querySelector('button'));
    expect(input).toHaveAttribute('type', 'text');
  });
});

describe('signing in', () => {
  it('posts the credentials, saves the session and goes to the patient area', async () => {
    api.post.mockResolvedValue({ data: { token: 'jwt-token', user: { id: '1', email: 'pat@test.local', name: 'Pat', role: 'PATIENT' } } });
    renderPage(<Login />);
    await fillAndSubmit();
    expect(api.post).toHaveBeenCalledWith('/auth/login', { email: 'pat@test.local', password: 'secret-123' });
    expect(localStorage.getItem('token')).toBe('jwt-token');
    expect(JSON.parse(localStorage.getItem('user'))).toMatchObject({ role: 'PATIENT' });
  });

  it('shows how many attempts are left after a wrong password', async () => {
    api.post.mockRejectedValue(attemptsLeft(3));
    renderPage(<Login />);
    await fillAndSubmit();
    expect(errorBox()).toHaveTextContent(en['login.attemptsLeft'].replace('{count}', '3'));
    expect(errorBox().querySelector('a')).toBeNull();
  });

  it('tells the user the account is locked, for how long, and offers a password reset', async () => {
    api.post.mockRejectedValue(locked(900));
    renderPage(<Login />);
    await fillAndSubmit();
    expect(errorBox()).toHaveTextContent(en['login.locked'].replace('{minutes}', '15'));
    const link = errorBox().querySelector('a');
    expect(link).toHaveAttribute('href', '/forgot-password');
    expect(link).toHaveTextContent(en['login.resetToUnlock']);
  });

  it('rounds the remaining lock time up to whole minutes (at least 1)', async () => {
    renderPage(<Login />);
    for (const [seconds, minutes] of [[61, '2'], [1, '1'], [300, '5']]) {
      api.post.mockRejectedValueOnce(locked(seconds));
      await fillAndSubmit();
      expect(errorBox()).toHaveTextContent(en['login.locked'].replace('{minutes}', minutes));
    }
  });

  it('removes the reset link again once a later attempt gets a normal answer', async () => {
    renderPage(<Login />);
    api.post.mockRejectedValueOnce(locked());
    await fillAndSubmit();
    expect(errorBox().querySelector('a')).not.toBeNull();
    api.post.mockRejectedValueOnce(attemptsLeft(4));
    await fillAndSubmit();
    expect(errorBox().querySelector('a')).toBeNull();
  });

  it('shows the server\'s message for other errors, or a translated fallback', async () => {
    renderPage(<Login />);
    api.post.mockRejectedValueOnce(rejection(500, { error: 'Internal server error' }));
    await fillAndSubmit();
    expect(errorBox()).toHaveTextContent('Internal server error');
    api.post.mockRejectedValueOnce(new Error('Network Error')); // no response at all
    await fillAndSubmit();
    expect(errorBox()).toHaveTextContent(en['login.error']);
  });

  it('shows the messages in the chosen language', async () => {
    api.post.mockRejectedValueOnce(attemptsLeft(2));
    renderPage(<Login />, { lang: 'hi' });
    await fillAndSubmit();
    expect(errorBox()).toHaveTextContent(hi['login.attemptsLeft'].replace('{count}', '2'));
    api.post.mockRejectedValueOnce(locked(900));
    await fillAndSubmit();
    expect(errorBox()).toHaveTextContent(hi['login.locked'].replace('{minutes}', '15'));
    expect(errorBox().querySelector('a')).toHaveTextContent(hi['login.resetToUnlock']);
  });
});

describe('a slow sign-in (the server is waking up)', () => {
  const slowLogin = () => {
    let finish;
    api.post.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    return () => finish({ data: { token: 't', user: { id: '1', email: 'a@b.co', name: 'A', role: 'PATIENT' } } });
  };

  it('stays quiet for a fast login', async () => {
    vi.useFakeTimers();
    api.post.mockResolvedValue({ data: { token: 't', user: { id: '1', email: 'a@b.co', name: 'A', role: 'PATIENT' } } });
    renderPage(<Login />);
    await fillAndSubmit();
    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('explains the wait after 3 seconds, and removes the notice when the login finishes', async () => {
    vi.useFakeTimers();
    const finish = slowLogin();
    renderPage(<Login />);
    await fillAndSubmit();
    await act(async () => { vi.advanceTimersByTime(2900); });
    expect(screen.queryByRole('status')).toBeNull();
    await act(async () => { vi.advanceTimersByTime(200); });
    expect(screen.getByRole('status')).toHaveTextContent(en['login.waking']);
    await act(async () => { finish(); });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('shows the notice in the chosen language', async () => {
    vi.useFakeTimers();
    slowLogin();
    renderPage(<Login />, { lang: 'hi' });
    await fillAndSubmit();
    await act(async () => { vi.advanceTimersByTime(3100); });
    expect(screen.getByRole('status')).toHaveTextContent(hi['login.waking']);
  });

  it('removes the notice when the slow login fails', async () => {
    vi.useFakeTimers();
    let fail;
    api.post.mockImplementation(() => new Promise((_, reject) => { fail = reject; }));
    renderPage(<Login />);
    await fillAndSubmit();
    await act(async () => { vi.advanceTimersByTime(3100); });
    expect(screen.getByRole('status')).toBeInTheDocument();
    await act(async () => { fail(attemptsLeft(4)); });
    expect(screen.queryByRole('status')).toBeNull();
    expect(errorBox()).toBeInTheDocument();
  });
});

describe('creating an account', () => {
  it('switches to the sign-up form with name and role fields, and posts to /auth/signup', async () => {
    api.post.mockResolvedValue({ data: { token: 't', user: { id: '2', email: 'new@test.local', name: 'New', role: 'DOCTOR' } } });
    renderPage(<Login />);
    fireEvent.click(screen.getByRole('button', { name: en['login.signUp'] }));
    expect(screen.getByRole('heading', { name: en['login.createTitle'] })).toBeInTheDocument();

    fireEvent.change(document.getElementById('name'), { target: { value: 'New Person' } });
    fireEvent.change(document.getElementById('role'), { target: { value: 'DOCTOR' } });
    await fillAndSubmit('new@test.local', 'long-enough-1');
    expect(api.post).toHaveBeenCalledWith('/auth/signup', { email: 'new@test.local', password: 'long-enough-1', name: 'New Person', role: 'DOCTOR' });
  });

  it('only offers patient and doctor roles (never admin)', () => {
    renderPage(<Login />);
    fireEvent.click(screen.getByRole('button', { name: en['login.signUp'] }));
    const values = [...document.getElementById('role').options].map((o) => o.value);
    expect(values).toEqual(['PATIENT', 'DOCTOR']);
  });

  it('clears the error when switching between sign-in and sign-up', async () => {
    api.post.mockRejectedValue(attemptsLeft(3));
    renderPage(<Login />);
    await fillAndSubmit();
    expect(errorBox()).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: en['login.signUp'] }));
    await waitFor(() => expect(errorBox()).toBeNull());
  });
});
