import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import LanguageSwitcher from '../src/i18n/LanguageSwitcher';
import { LanguageProvider, useI18n } from '../src/i18n/LanguageContext';
import hi from '../src/i18n/hi';

const Heading = () => {
  const { t } = useI18n();
  return <h1>{t('login.welcome')}</h1>;
};
const mount = () => render(<LanguageProvider><LanguageSwitcher /><Heading /></LanguageProvider>);

describe('language drop-down', () => {
  it('lists the six languages by their own names', () => {
    mount();
    const options = [...screen.getByRole('combobox').options].map((o) => o.textContent);
    expect(options).toEqual(['English', 'हिन्दी', 'मराठी', 'বাংলা', 'தமிழ்', 'తెలుగు']);
  });

  it('is labelled for screen readers', () => {
    mount();
    expect(screen.getByRole('combobox', { name: 'Language' })).toBeInTheDocument();
  });

  it('shows the current language and switches the whole page when another is chosen', () => {
    mount();
    expect(screen.getByRole('combobox')).toHaveValue('en');
    expect(screen.getByRole('heading')).toHaveTextContent('Welcome back');
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'hi' } });
    expect(screen.getByRole('heading')).toHaveTextContent(hi['login.welcome']);
    expect(screen.getByRole('combobox', { name: hi['lang.label'] })).toHaveValue('hi');
    expect(localStorage.getItem('medilink.lang')).toBe('hi');
  });

  it('shows only the language name: no browser arrow and no @tailwindcss/forms chevron', () => {
    mount();
    const classes = screen.getByRole('combobox').className.split(/\s+/);
    expect(classes).toContain('appearance-none'); // removes the browser's own arrow
    expect(classes).toContain('bg-none');         // removes the chevron the forms plugin paints as a background image
    expect(classes).toContain('border-0');
  });
});
