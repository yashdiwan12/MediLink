import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '../src/i18n/en';
import hi from '../src/i18n/hi';
import mr from '../src/i18n/mr';
import bn from '../src/i18n/bn';
import ta from '../src/i18n/ta';
import te from '../src/i18n/te';

const LANGUAGES = { hi, mr, bn, ta, te };
const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');

describe.each(Object.entries(LANGUAGES))('%s translation', (code, dict) => {
  it('has exactly the same keys as English', () => {
    const missing = Object.keys(en).filter((k) => !(k in dict));
    const extra = Object.keys(dict).filter((k) => !(k in en));
    expect({ missing, extra }).toEqual({ missing: [], extra: [] });
  });

  it('keeps every {placeholder} that English has (and adds none)', () => {
    const wrong = Object.keys(en).filter((k) => k in dict && placeholders(dict[k]) !== placeholders(en[k]));
    expect(wrong).toEqual([]);
  });

  it('has no empty strings', () => {
    expect(Object.entries(dict).filter(([, v]) => !String(v).trim())).toEqual([]);
  });

  it('actually translates the text (not left in English)', () => {
    const KEEP_AS_IS = /^(role|gender|login\.(signIn|patient|doctor))/; // short words that may be borrowed
    const untranslated = Object.keys(en).filter((k) => !KEEP_AS_IS.test(k) && dict[k] === en[k] && /[A-Za-z]{4,}/.test(dict[k]));
    expect(untranslated).toEqual([]);
  });
});

describe('translation keys used in the code', () => {
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
  const files = walk(path.resolve(__dirname, '../src')).filter((f) => /\.(tsx?|jsx?)$/.test(f) && !f.includes(`${path.sep}i18n${path.sep}`));
  const used = new Set(files.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/\bt\(\s*[`']([\w.]+)[`']/g)].map((m) => m[1])));

  it('all exist in the English dictionary', () => {
    expect([...used].filter((k) => !(k in en))).toEqual([]);
    expect(used.size).toBeGreaterThan(50); // the scan found the code's t('...') calls
  });
});
