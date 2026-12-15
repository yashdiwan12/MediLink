import React, { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import api from '../api';
import { useI18n } from '../i18n/LanguageContext';
import LanguageSwitcher from '../i18n/LanguageSwitcher';

const inputClass =
  'w-full px-4 py-3 rounded-lg border border-outline-variant bg-surface focus:ring-2 focus:ring-primary focus:border-primary transition-colors font-body-md text-body-md';

const ResetPassword = () => {
  const { t } = useI18n();
  const [params] = useSearchParams();
  const token = params.get('token') || '';

  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (password !== confirm) return setError(t('reset.mismatch'));
    setLoading(true);
    try {
      await api.post('/auth/reset-password', { token, password });
      setDone(true);
    } catch (err: any) {
      setError(err.response?.data?.error || t('reset.error'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="bg-surface-background min-h-screen flex items-center justify-center p-6 text-on-surface antialiased">
      <div className="fixed top-4 right-4 z-50"><LanguageSwitcher /></div>
      <div className="w-full max-w-md bg-white rounded-2xl shadow-[0px_4px_6px_-1px_rgba(0,0,0,0.05)] border border-outline-variant/30 p-8 sm:p-10">
        <h2 className="font-headline-lg text-headline-lg text-on-surface mb-2">{t('reset.title')}</h2>

        {!token ? (
          <>
            <p className="font-body-md text-body-md text-on-surface-variant mb-6">
              {t('reset.incomplete')}
            </p>
            <Link to="/forgot-password" className="text-primary hover:text-primary-fixed-variant font-label-md text-label-md">
              {t('reset.requestNew')}
            </Link>
          </>
        ) : done ? (
          <>
            <p className="font-body-md text-body-md text-on-surface-variant mb-6">
              {t('reset.done')}
            </p>
            <Link to="/login" className="inline-block py-3 px-6 bg-primary text-on-primary rounded-lg font-label-md text-label-md hover:bg-on-primary-fixed-variant transition-colors shadow-sm">
              {t('reset.goSignIn')}
            </Link>
          </>
        ) : (
          <>
            <p className="font-body-md text-body-md text-on-surface-variant mb-6">{t('reset.hint')}</p>

            {error && (
              <div className="mb-6 p-4 bg-error-container text-on-error-container rounded-lg font-body-md text-sm">
                {error}{' '}
                {/invalid|expired/i.test(error) && (
                  <Link to="/forgot-password" className="underline">{t('reset.requestNew')}</Link>
                )}
              </div>
            )}

            <form className="space-y-6" onSubmit={handleSubmit}>
              <div>
                <label className="block font-label-md text-label-md text-on-surface mb-2 uppercase tracking-wide text-xs" htmlFor="password">
                  {t('reset.newPassword')}
                </label>
                <div className="relative">
                  <input id="password" type={showPassword ? 'text' : 'password'} required minLength={8} placeholder="••••••••"
                    value={password} onChange={e => setPassword(e.target.value)} className={`${inputClass} pr-12`} />
                  <button type="button" onClick={() => setShowPassword(p => !p)}
                    className="absolute inset-y-0 right-0 pr-3 flex items-center text-on-surface-variant hover:text-on-surface transition-colors">
                    <span className="material-symbols-outlined text-[20px]">{showPassword ? 'visibility_off' : 'visibility'}</span>
                  </button>
                </div>
              </div>

              <div>
                <label className="block font-label-md text-label-md text-on-surface mb-2 uppercase tracking-wide text-xs" htmlFor="confirm">
                  {t('reset.confirm')}
                </label>
                <input id="confirm" type={showPassword ? 'text' : 'password'} required minLength={8} placeholder="••••••••"
                  value={confirm} onChange={e => setConfirm(e.target.value)} className={inputClass} />
              </div>

              <button type="submit" disabled={loading}
                className="w-full py-3 px-4 bg-primary text-on-primary rounded-lg font-label-md text-label-md hover:bg-on-primary-fixed-variant transition-colors shadow-sm flex justify-center items-center">
                {loading ? <span className="material-symbols-outlined animate-spin">progress_activity</span> : t('reset.update')}
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  );
};

export default ResetPassword;
