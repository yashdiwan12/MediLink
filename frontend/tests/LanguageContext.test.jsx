import { act, render, renderHook, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LANGUAGES, LanguageProvider, useI18n } from '../src/i18n/LanguageContext';
import en from '../src/i18n/en';
import hi from '../src/i18n/hi';
import ta from '../src/i18n/ta';

const wrapper = ({ children }) => <LanguageProvider>{children}</LanguageProvider>;
const mount = () => renderHook(() => useI18n(), { wrapper });

describe('choosing the language', () => {
  it('starts in English when nothing is saved and the browser prefers something unsupported', () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['fr-FR']);
    expect(mount().result.current.lang).toBe('en');
  });

  it('uses the browser language when it is supported', () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['fr-FR', 'ta-IN', 'en']);
    expect(mount().result.current.lang).toBe('ta');
  });

  it('prefers the saved choice over the browser language', () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['ta-IN']);
    localStorage.setItem('medilink.lang', 'hi');
    expect(mount().result.current.lang).toBe('hi');
  });

  it('ignores a saved value that is not a supported language', () => {
    localStorage.setItem('medilink.lang', 'klingon');
    expect(mount().result.current.lang).toBe('en');
  });

  it('switches language, remembers it, and sets <html lang>', () => {
    const { result } = mount();
    act(() => result.current.setLang('te'));
    expect(result.current.lang).toBe('te');
    expect(localStorage.getItem('medilink.lang')).toBe('te');
    expect(document.documentElement.lang).toBe('te');
  });

  it('offers six languages, each shown in its own script', () => {
    expect(LANGUAGES.map((l) => l.label)).toEqual(['English', 'हिन्दी', 'मराठी', 'বাংলা', 'தமிழ்', 'తెలుగు']);
  });

  it('gives each language a matching speech-recognition locale', () => {
    const { result } = mount();
    for (const l of LANGUAGES) {
      act(() => result.current.setLang(l.code));
      expect(result.current.speechLang).toBe(`${l.code}-IN`);
    }
  });
});

describe('t() translating text', () => {
  it('returns the text in the current language', () => {
    const { result } = mount();
    expect(result.current.t('login.signIn')).toBe(en['login.signIn']);
    act(() => result.current.setLang('hi'));
    expect(result.current.t('login.welcome')).toBe(hi['login.welcome']);
    act(() => result.current.setLang('ta'));
    expect(result.current.t('login.welcome')).toBe(ta['login.welcome']);
  });

  it('fills in {placeholders}', () => {
    const { result } = mount();
    expect(result.current.t('login.attemptsLeft', { count: 3 })).toContain(': 3');
    expect(result.current.t('appts.changesClosedTip', { hours: 24 })).toContain('24');
  });

  it('leaves an unfilled placeholder visible instead of printing "undefined"', () => {
    const { result } = mount();
    expect(result.current.t('login.attemptsLeft')).toContain('{count}');
    expect(result.current.t('login.attemptsLeft')).not.toContain('undefined');
  });

  it('falls back to the key itself for an unknown key, so a page never breaks', () => {
    const { result } = mount();
    expect(result.current.t('no.such.key')).toBe('no.such.key');
  });

  it('refuses to be used outside the provider', () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => renderHook(() => useI18n())).toThrow(/LanguageProvider/);
    quiet.mockRestore();
  });
});

describe('formatting helpers', () => {
  it('formats times in 12-hour form for English', () => {
    const { result } = mount();
    expect(result.current.formatTime('14:30')).toMatch(/^2:30\s?pm$/i);
    expect(result.current.formatTime('09:05')).toMatch(/^9:05\s?am$/i);
    expect(result.current.formatTime('00:00')).toMatch(/^12:00\s?am$/i);
    expect(result.current.formatTime('12:00')).toMatch(/^12:00\s?pm$/i);
  });

  it("formats times and dates with the chosen language's own digits and month names", () => {
    const { result } = mount();
    act(() => result.current.setLang('mr'));
    expect(result.current.formatTime('14:30')).toMatch(/२:३०/);          // Devanagari digits
    act(() => result.current.setLang('bn'));
    expect(result.current.formatTime('14:30')).toMatch(/২:৩০/);          // Bengali digits
    expect(result.current.formatDate('2030-01-07T00:00:00.000Z')).toMatch(/৭.*২০৩০/);
    act(() => result.current.setLang('hi'));
    expect(result.current.formatDate('2030-01-07T00:00:00.000Z')).toMatch(/जन/); // Hindi month name
  });

  it("shows a stored UTC date as the same calendar day, whatever the viewer's timezone", () => {
    const { result } = mount();
    const shown = result.current.formatDate('2030-01-07T00:00:00.000Z');
    expect(shown).toMatch(/7/);
    expect(shown).toMatch(/Jan/);
    expect(shown).toMatch(/2030/);
  });

  it('adds "Dr." only when the name does not already have it', () => {
    const { result } = mount();
    expect(result.current.doctorName('Cristina Yang')).toBe('Dr. Cristina Yang');
    expect(result.current.doctorName('Dr. Cristina Yang')).toBe('Dr. Cristina Yang');
    expect(result.current.doctorName('dr Yang')).toBe('dr Yang');
    expect(result.current.doctorName('Drake Ramoray')).toBe('Dr. Drake Ramoray'); // "Dr" inside a name is not a title
  });
});

describe('<LanguageProvider>', () => {
  it('re-renders everything below it when the language changes', () => {
    const Probe = () => {
      const { t, setLang } = useI18n();
      return <button onClick={() => setLang('hi')}>{t('nav.signOut')}</button>;
    };
    render(<LanguageProvider><Probe /></LanguageProvider>);
    expect(screen.getByRole('button')).toHaveTextContent(en['nav.signOut']);
    act(() => screen.getByRole('button').click());
    expect(screen.getByRole('button')).toHaveTextContent(hi['nav.signOut']);
  });
});
