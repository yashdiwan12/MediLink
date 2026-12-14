import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../api';

const inputClass =
  'w-full px-4 py-3 rounded-lg border border-outline-variant bg-surface focus:ring-2 focus:ring-primary focus:border-primary transition-colors font-body-md text-body-md';

const ForgotPassword = () => {
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await api.post('/auth/forgot-password', { email });
      setSent(true);
    } catch (err: any) {
      setError(err.response?.data?.error || 'Something went wrong. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="bg-surface-background min-h-screen flex items-center justify-center p-6 text-on-surface antialiased">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-[0px_4px_6px_-1px_rgba(0,0,0,0.05)] border border-outline-variant/30 p-8 sm:p-10">
        <h2 className="font-headline-lg text-headline-lg text-on-surface mb-2">Forgot your password?</h2>

        {sent ? (
          <>
            <p className="font-body-md text-body-md text-on-surface-variant mb-6">
              If an account exists for <strong>{email}</strong>, we've sent a password reset link. It expires in 30 minutes.
              Check your spam folder if it doesn't arrive.
            </p>
            <Link to="/login" className="text-primary hover:text-primary-fixed-variant font-label-md text-label-md">
              Back to sign in
            </Link>
          </>
        ) : (
          <>
            <p className="font-body-md text-body-md text-on-surface-variant mb-6">
              Enter your email and we'll send you a link to choose a new password.
            </p>

            {error && (
              <div className="mb-6 p-4 bg-error-container text-on-error-container rounded-lg font-body-md text-sm">{error}</div>
            )}

            <form className="space-y-6" onSubmit={handleSubmit}>
              <div>
                <label className="block font-label-md text-label-md text-on-surface mb-2 uppercase tracking-wide text-xs" htmlFor="email">
                  Email Address
                </label>
                <input id="email" type="email" required placeholder="you@example.com" value={email}
                  onChange={e => setEmail(e.target.value)} className={inputClass} />
              </div>

              <button type="submit" disabled={loading}
                className="w-full py-3 px-4 bg-primary text-on-primary rounded-lg font-label-md text-label-md hover:bg-on-primary-fixed-variant transition-colors shadow-sm flex justify-center items-center">
                {loading ? <span className="material-symbols-outlined animate-spin">progress_activity</span> : 'Send reset link'}
              </button>
            </form>

            <div className="mt-6 text-center">
              <Link to="/login" className="text-primary hover:text-primary-fixed-variant font-label-md text-label-md text-sm">
                Back to sign in
              </Link>
            </div>
          </>
        )}
      </div>
    </div>
  );
};

export default ForgotPassword;
