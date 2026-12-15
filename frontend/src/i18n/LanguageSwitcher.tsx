import React from 'react';
import { LANGUAGES, useI18n, type LanguageCode } from './LanguageContext';

// Language drop-down. Each language is shown in its own script so people can find theirs.
const LanguageSwitcher = ({ className = '' }: { className?: string }) => {
  const { lang, setLang, t } = useI18n();
  return (
    <label className={`flex items-center gap-1 rounded-lg px-2 py-1 hover:bg-surface-container transition-colors cursor-pointer ${className}`} title={t('lang.label')}>
      <span className="material-symbols-outlined text-[20px] text-on-surface-variant" aria-hidden="true">translate</span>
      <select
        aria-label={t('lang.label')}
        value={lang}
        onChange={(e) => setLang(e.target.value as LanguageCode)}
        // appearance-none removes the browser's arrow and bg-none removes the one @tailwindcss/forms
        // paints as a background image, so only the language name shows
        className="appearance-none bg-none bg-transparent border-0 p-0 h-6 leading-6 text-label-md font-label-md text-on-surface cursor-pointer focus:outline-none focus:ring-0"
      >
        {LANGUAGES.map((l) => (
          <option key={l.code} value={l.code}>{l.label}</option>
        ))}
      </select>
    </label>
  );
};

export default LanguageSwitcher;
