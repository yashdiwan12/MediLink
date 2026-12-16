# MediLink Frontend

The React single-page app for MediLink. See the [root README](../README.md) for the whole project and [System_Design.md](../System_Design.md) for how it fits together.

## Stack

React 19, Vite, Tailwind CSS (with `@tailwindcss/forms`), React Router, Axios. Tests use Vitest, jsdom and Testing Library.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Start the dev server on http://localhost:5173 |
| `npm run build` | Production build into `dist/` |
| `npm run preview` | Serve the production build locally |
| `npm run lint` | Lint with Oxlint |
| `npm test` | Run the test suite once (`npm run test:watch` to keep it running) |

The API address comes from `VITE_API_URL` (default `http://localhost:5000/api`).

## Structure

```text
src/
  pages/        Login, ForgotPassword, ResetPassword, Home, PatientDashboard (booking),
                MyAppointments, DoctorDashboard, AdminDashboard
  layouts/      DashboardLayout (top bar, language switcher, sign out)
  context/      AuthContext (session in localStorage, role-based redirect)
  i18n/         en.ts and one file per language, LanguageContext, LanguageSwitcher
  hooks/        useSpeechToText (voice input for symptoms)
  api.ts        Axios instance that adds the JWT
tests/          Component and logic tests
```

## Languages

The patient-facing pages are available in English, Hindi, Marathi, Bengali, Tamil and Telugu. Text goes through `t('some.key')` from `useI18n()`, with `{placeholders}` filled in by `t('key', { name })`.

To add a language:

1. Copy `src/i18n/en.ts` to a new file (for example `gu.ts`) and translate every value, keeping the `{placeholders}`.
2. Register it in the `LANGUAGES` list in `src/i18n/LanguageContext.tsx` with its display name and locale code.

`tests/i18n.parity.test.js` fails if a language is missing a key or placeholder, left text untranslated, or if the code uses a key that does not exist. To add a new piece of text, add the key to `en.ts` and to every other language file.

Staff dashboards (doctor and admin) are English only.

## Voice input

The symptoms box has a microphone button built on the browser's `SpeechRecognition` API (Chrome, Edge, Safari). It listens in the current site language. There is no server involvement: the browser vendor's speech service processes the audio, and the page says so. Where the API is missing (Firefox) the button is disabled with an explanation.

## Notes

- Tailwind's forms plugin paints its own arrow on every `<select>` as a background image, so a select that must look arrow-free needs both `appearance-none` and `bg-none` (see `LanguageSwitcher.tsx`).
- The login page calls `/warmup` on load to wake the free-tier server and database, and shows a notice if sign-in is slow. See "Running on free-tier hosting" in the design document.
