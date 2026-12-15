import React from 'react';
import { LANGUAGES, useI18n, type LanguageCode } from './LanguageContext';

// Language drop-down. Each language is shown in its own script so people can find theirs.
const LanguageSwitcher = ({ className = '' }: { className?: string }) => {
  const { lang, setLang, t } = useI18n();
  return (
    <label className={`flex items-center gap-1.5 ${className}`} title={t('lang.label')}>
      <span className="material-symbols-outlined text-[20px] text-on-surface-variant" aria-hidden="true">translate</span>
      <select
        aria-label={t('lang.label')}
        value={lang}
        onChange={(e) => setLang(e.target.value as LanguageCode)}
        className="text-label-md font-label-md rounded-lg border border-outline-variant bg-surface text-on-surface px-2 py-1.5 cursor-pointer focus:ring-2 focus:ring-primary focus:border-primary"
      >
        {LANGUAGES.map((l) => (
          <option key={l.code} value={l.code}>{l.label}</option>
        ))}
      </select>
    </label>
  );
};

export default LanguageSwitcher;
