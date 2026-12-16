import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { LanguageProvider } from '../src/i18n/LanguageContext';
import { AuthProvider } from '../src/context/AuthContext';

// Renders a component the way the real app does: inside the language, router and auth providers.
export const renderPage = (ui, { lang = 'en', route = '/' } = {}) => {
  localStorage.setItem('medilink.lang', lang);
  return render(
    <LanguageProvider>
      <MemoryRouter initialEntries={[route]}>
        <AuthProvider>{ui}</AuthProvider>
      </MemoryRouter>
    </LanguageProvider>
  );
};

// A stand-in for the browser's speech engine that tests can drive by hand.
export class FakeSpeechRecognition {
  static last = null;
  constructor() {
    FakeSpeechRecognition.last = this;
    this.started = false;
  }
  start() { this.started = true; }
  stop() { this.started = false; this.onend?.(); }
  abort() { this.started = false; this.onend?.(); }
  // `items` is every result so far (as in a real event); `resultIndex` points at the first new one
  say(items, resultIndex = 0) {
    this.onresult?.({
      resultIndex,
      results: items.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal })),
    });
  }
  fail(error) { this.onerror?.({ error }); this.onend?.(); }
}
