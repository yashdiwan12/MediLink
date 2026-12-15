import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import api from '../api';
import { useI18n } from '../i18n/LanguageContext';
import LanguageSwitcher from '../i18n/LanguageSwitcher';

const SLOW_LOGIN_MS = 3000;

const Login = () => {
  const { login } = useAuth();
  const { t } = useI18n();
  const [isLogin, setIsLogin] = useState(true);
  const [form, setForm] = useState({ email: '', password: '', name: '', role: 'PATIENT' });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [locked, setLocked] = useState(false);
  const [slow, setSlow] = useState(false);

  // Free hosting puts the server and the database to sleep when idle. Waking them takes a while, so
  // start now: they are warm by the time the password has been typed. Failures are irrelevant here.
  useEffect(() => { api.get('/warmup', { timeout: 60000 }).catch(() => {}); }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLocked(false);
    setLoading(true);
    // If the server is still waking up, say so instead of leaving a spinner with no explanation
    const slowTimer = setTimeout(() => setSlow(true), SLOW_LOGIN_MS);
    try {
      const endpoint = isLogin ? '/auth/login' : '/auth/signup';
      const payload = isLogin ? { email: form.email, password: form.password } : form;
      const res = await api.post(endpoint, payload);
      login(res.data.user, res.data.token);
    } catch (err: any) {
      const data = err.response?.data;
      if (err.response?.status === 429 && data?.locked) {
        // Too many wrong passwords: show how long, and offer the password reset to unlock now
        setLocked(true);
        setError(t('login.locked', { minutes: Math.max(1, Math.ceil((data.retryAfterSeconds ?? 900) / 60)) }));
      } else if (typeof data?.attemptsRemaining === 'number') {
        setError(t('login.attemptsLeft', { count: data.attemptsRemaining }));
      } else {
        setError(data?.error || t('login.error'));
      }
    } finally {
      clearTimeout(slowTimer);
      setSlow(false);
      setLoading(false);
    }
  };

  return (
    <div className="bg-surface-background min-h-screen md:h-screen md:overflow-hidden flex text-on-surface antialiased">
      <div className="fixed top-4 right-4 z-50"><LanguageSwitcher /></div>
      <div className="flex-1 flex flex-col md:flex-row w-full">
        {/* Left Side: Hero Section */}
        <div 
          className="hidden md:flex flex-col w-1/2 px-12 lg:px-20 py-8 text-on-primary relative overflow-hidden shrink-0"
          style={{
            backgroundColor: '#2563eb',
            backgroundImage: 'radial-gradient(circle at 100% 0%, #3b82f6 0%, transparent 50%), radial-gradient(circle at 0% 100%, #1d4ed8 0%, transparent 50%)'
          }}
        >
          {/* Decorative Elements */}
          <div className="absolute top-0 right-0 w-96 h-96 bg-white/5 rounded-full blur-3xl -translate-y-1/2 translate-x-1/2"></div>
          <div className="absolute bottom-0 left-0 w-80 h-80 bg-white/5 rounded-full blur-3xl translate-y-1/3 -translate-x-1/3"></div>
          
          <div className="relative z-10 flex flex-col h-full justify-center max-w-xl mx-auto">
            <div className="mb-8 [@media(min-height:900px)]:mb-12 [@media(max-height:760px)]:mb-4">
              <span className="font-headline-md text-headline-md font-bold tracking-tight">MediLink</span>
            </div>
            
            <h1 className="font-display-lg text-display-lg [@media(max-height:820px)]:text-[2.5rem] mb-4 [@media(min-height:900px)]:mb-6">
              {t('login.heroTitle1')}<br/>{t('login.heroTitle2')}
            </h1>
            
            <p className="font-body-lg text-body-lg text-on-primary/90 mb-8 [@media(min-height:900px)]:mb-12 [@media(max-height:760px)]:mb-4 max-w-lg">
              {t('login.heroText')}
            </p>
            
            <div className="space-y-5 [@media(min-height:900px)]:space-y-8 [@media(max-height:680px)]:hidden">
              {/* Feature 1 */}
              <div className="flex items-start gap-4">
                <div className="flex-shrink-0 w-12 h-12 rounded-xl bg-white/10 backdrop-blur-sm flex items-center justify-center border border-white/20">
                  <span className="material-symbols-outlined text-white">calendar_month</span>
                </div>
                <div>
                  <h3 className="font-label-md text-label-md text-white mb-1">{t('login.f1Title')}</h3>
                  <p className="font-body-md text-body-md text-on-primary/80">{t('login.f1Text')}</p>
                </div>
              </div>
              
              {/* Feature 2 */}
              <div className="flex items-start gap-4">
                <div className="flex-shrink-0 w-12 h-12 rounded-xl bg-white/10 backdrop-blur-sm flex items-center justify-center border border-white/20">
                  <span className="material-symbols-outlined text-white">psychology</span>
                </div>
                <div>
                  <h3 className="font-label-md text-label-md text-white mb-1">{t('login.f2Title')}</h3>
                  <p className="font-body-md text-body-md text-on-primary/80">{t('login.f2Text')}</p>
                </div>
              </div>
              
              {/* Feature 3 */}
              <div className="flex items-start gap-4">
                <div className="flex-shrink-0 w-12 h-12 rounded-xl bg-white/10 backdrop-blur-sm flex items-center justify-center border border-white/20">
                  <span className="material-symbols-outlined text-white">security</span>
                </div>
                <div>
                  <h3 className="font-label-md text-label-md text-white mb-1">{t('login.f3Title')}</h3>
                  <p className="font-body-md text-body-md text-on-primary/80">{t('login.f3Text')}</p>
                </div>
              </div>
            </div>
          </div>
        </div>
        
        {/* Right Side: Login Card */}
        <div className="flex-1 flex flex-col p-8 pt-16 md:pt-14 md:pb-6 bg-surface-background md:overflow-y-auto">
          <div className="my-auto mx-auto w-full max-w-md bg-white rounded-2xl shadow-[0px_4px_6px_-1px_rgba(0,0,0,0.05)] border border-outline-variant/30 p-8 sm:p-10 [@media(max-height:820px)]:sm:p-6">
            <div className="mb-6">
              <h2 className="font-headline-lg text-headline-lg text-on-surface mb-2">
                {isLogin ? t('login.welcome') : t('login.createTitle')}
              </h2>
              <p className="font-body-md text-body-md text-on-surface-variant">
                {isLogin ? t('login.welcomeSub') : t('login.createSub')}
              </p>
            </div>
            
            {error && (
              <div className="mb-6 p-4 bg-error-container text-on-error-container rounded-lg font-body-md text-sm">
                {error}
                {locked && (
                  <Link to="/forgot-password" className="ml-1 font-semibold underline">{t('login.resetToUnlock')}</Link>
                )}
              </div>
            )}
            
            <form className="space-y-5 [@media(max-height:720px)]:space-y-3" onSubmit={handleSubmit}>
              {!isLogin && (
                <div>
                  <label className="block font-label-md text-label-md text-on-surface mb-2 uppercase tracking-wide text-xs" htmlFor="name">
                    {t('login.fullName')}
                  </label>
                  <input 
                    id="name"
                    type="text" 
                    required 
                    placeholder="John Doe"
                    value={form.name} 
                    onChange={e => setForm({ ...form, name: e.target.value })}
                    className="w-full px-4 py-3 [@media(max-height:720px)]:py-2 rounded-lg border border-outline-variant bg-surface focus:ring-2 focus:ring-primary focus:border-primary transition-colors font-body-md text-body-md" 
                  />
                </div>
              )}

              <div>
                <label className="block font-label-md text-label-md text-on-surface mb-2 uppercase tracking-wide text-xs" htmlFor="email">
                  {t('login.email')}
                </label>
                <input 
                  id="email"
                  type="email" 
                  required 
                  placeholder="you@example.com"
                  value={form.email} 
                  onChange={e => setForm({ ...form, email: e.target.value })}
                  className="w-full px-4 py-3 [@media(max-height:720px)]:py-2 rounded-lg border border-outline-variant bg-surface focus:ring-2 focus:ring-primary focus:border-primary transition-colors font-body-md text-body-md" 
                />
              </div>
              
              <div>
                <div className="flex justify-between items-center mb-2">
                  <label className="block font-label-md text-label-md text-on-surface uppercase tracking-wide text-xs" htmlFor="password">
                    {t('login.password')}
                  </label>
                  {isLogin && (
                    <Link to="/forgot-password" className="font-label-md text-label-md text-primary hover:text-primary-fixed-variant transition-colors text-sm">
                      {t('login.forgot')}
                    </Link>
                  )}
                </div>
                <div className="relative">
                  <input 
                    id="password"
                    type={showPassword ? 'text' : 'password'}
                    required 
                    placeholder="••••••••"
                    value={form.password}
                    onChange={e => setForm({ ...form, password: e.target.value })}
                    className="w-full px-4 py-3 [@media(max-height:720px)]:py-2 pr-12 rounded-lg border border-outline-variant bg-surface focus:ring-2 focus:ring-primary focus:border-primary transition-colors font-body-md text-body-md" 
                  />
                  <button 
                    type="button" 
                    onClick={() => setShowPassword(p => !p)}
                    className="absolute inset-y-0 right-0 pr-3 flex items-center text-on-surface-variant hover:text-on-surface transition-colors"
                  >
                    <span className="material-symbols-outlined text-[20px]">
                      {showPassword ? 'visibility_off' : 'visibility'}
                    </span>
                  </button>
                </div>
              </div>

              {!isLogin && (
                <div>
                  <label className="block font-label-md text-label-md text-on-surface mb-2 uppercase tracking-wide text-xs" htmlFor="role">
                    {t('login.roleLabel')}
                  </label>
                  <select 
                    id="role"
                    value={form.role} 
                    onChange={e => setForm({ ...form, role: e.target.value })}
                    className="w-full px-4 py-3 [@media(max-height:720px)]:py-2 rounded-lg border border-outline-variant bg-surface focus:ring-2 focus:ring-primary focus:border-primary transition-colors font-body-md text-body-md"
                  >
                    <option value="PATIENT">{t('login.patient')}</option>
                    <option value="DOCTOR">{t('login.doctor')}</option>
                  </select>
                </div>
              )}
              
              <button 
                type="submit" 
                disabled={loading}
                className="w-full py-3 [@media(max-height:720px)]:py-2.5 px-4 bg-primary text-on-primary rounded-lg font-label-md text-label-md hover:bg-on-primary-fixed-variant transition-colors shadow-sm flex justify-center items-center"
              >
                {loading ? (
                  <span className="material-symbols-outlined animate-spin">progress_activity</span>
                ) : (
                  isLogin ? t('login.signIn') : t('login.createAccount')
                )}
              </button>
              {slow && (
                <p role="status" className="text-center font-body-md text-body-md text-on-surface-variant text-sm">
                  {t('login.waking')}
                </p>
              )}
            </form>
            
            <div className="mt-6 pt-5 border-t border-outline-variant/30 text-center">
              <p className="font-body-md text-body-md text-on-surface-variant">
                {isLogin ? t('login.noAccount') : t('login.haveAccount')}{' '}
                <button 
                  type="button"
                  onClick={() => { setIsLogin(!isLogin); setError(''); }}
                  className="font-label-md text-label-md text-primary hover:text-primary-fixed-variant transition-colors"
                >
                  {isLogin ? t('login.signUp') : t('login.signInLink')}
                </button>
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default Login;
