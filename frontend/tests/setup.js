import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, vi } from 'vitest';

// Every test starts with no saved language and no stored login.
beforeEach(() => {
  localStorage.clear();
  document.documentElement.lang = 'en';
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks(); // undo spies (e.g. a faked browser language) so tests cannot affect each other
  vi.clearAllMocks();
  delete window.SpeechRecognition;
  delete window.webkitSpeechRecognition;
});
