import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import en, { type Dictionary, type TranslationKey } from './en';
import hi from './hi';
import mr from './mr';
import bn from './bn';
import ta from './ta';
import te from './te';

// `locale` drives date/time formatting; `speech` is the language code given to speech recognition.
export const LANGUAGES = [
  { code: 'en', label: 'English', locale: 'en-IN', speech: 'en-IN', dict: en },
  { code: 'hi', label: 'हिन्दी', locale: 'hi-IN', speech: 'hi-IN', dict: hi },
  { code: 'mr', label: 'मराठी', locale: 'mr-IN', speech: 'mr-IN', dict: mr },
  { code: 'bn', label: 'বাংলা', locale: 'bn-IN', speech: 'bn-IN', dict: bn },
  { code: 'ta', label: 'தமிழ்', locale: 'ta-IN', speech: 'ta-IN', dict: ta },
  { code: 'te', label: 'తెలుగు', locale: 'te-IN', speech: 'te-IN', dict: te },
] as const;

export type LanguageCode = (typeof LANGUAGES)[number]['code'];

const STORAGE_KEY = 'medilink.lang';

const isSupported = (code: string | null | undefined): code is LanguageCode =>
  LANGUAGES.some((l) => l.code === code);

// Saved choice first, then the browser's language, then English.
const detectLanguage = (): LanguageCode => {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (isSupported(saved)) return saved;
  } catch { /* storage unavailable */ }
  for (const tag of navigator.languages ?? [navigator.language]) {
    const base = tag?.slice(0, 2).toLowerCase();
    if (isSupported(base)) return base;
  }
  return 'en';
};

interface I18n {
  lang: LanguageCode;
  setLang: (code: LanguageCode) => void;
  locale: string;
  speechLang: string;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
  formatTime: (hhmm: string) => string; // "14:30" -> "2:30 PM" / "दोपहर 2:30"
  formatDate: (iso: string) => string;
  doctorName: (name: string) => string; // adds "Dr." unless the name already has it
}

const LanguageContext = createContext<I18n | null>(null);

export const LanguageProvider = ({ children }: { children: React.ReactNode }) => {
  const [lang, setLangState] = useState<LanguageCode>(detectLanguage);
  const current = LANGUAGES.find((l) => l.code === lang)!;

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const setLang = useCallback((code: LanguageCode) => {
    setLangState(code);
    try { localStorage.setItem(STORAGE_KEY, code); } catch { /* storage unavailable */ }
  }, []);

  const value = useMemo<I18n>(() => {
    const dict: Dictionary = current.dict;
    return {
      lang,
      setLang,
      locale: current.locale,
      speechLang: current.speech,
      // Falls back to English, then to the key itself, so a missing translation never breaks a page.
      t: (key, vars) => {
        const text = dict[key] ?? en[key] ?? key;
        return vars ? text.replace(/\{(\w+)\}/g, (_, name) => String(vars[name] ?? `{${name}}`)) : text;
      },
      formatTime: (hhmm) => {
        const [h, m] = hhmm.split(':').map(Number);
        return new Date(Date.UTC(2000, 0, 1, h, m)).toLocaleTimeString(current.locale, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
      },
      formatDate: (iso) =>
        new Date(iso).toLocaleDateString(current.locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }),
      doctorName: (name) => (/^dr\.?\s/i.test(name) ? name : `Dr. ${name}`),
    };
  }, [lang, current, setLang]);

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
};

// eslint-disable-next-line react-refresh/only-export-components
export const useI18n = (): I18n => {
  const ctx = useContext(LanguageContext);
  if (!ctx) throw new Error('useI18n must be used inside <LanguageProvider>');
  return ctx;
};
