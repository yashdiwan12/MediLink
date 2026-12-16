import { beforeEach, describe, expect, it, vi } from 'vitest';

// These tests check what is SENT to the AI provider, so they use the real ai.ts with a fake Groq client.
const { create } = vi.hoisted(() => ({ create: vi.fn() }));
vi.unmock('../../src/services/ai');
vi.mock('groq-sdk', () => ({ default: class { chat = { completions: { create } }; } }));

import { generatePostVisitSummary, generatePreVisitSummary, redactIdentifiers } from '../../src/services/ai';

const reply = (obj: unknown) => ({ choices: [{ message: { content: JSON.stringify(obj) } }] });
const sentPrompt = () => create.mock.calls.at(-1)![0].messages[0].content as string;

// (braces matter: a function returned from beforeEach is run by Vitest as a cleanup callback)
beforeEach(() => { create.mockReset(); });

describe('redactIdentifiers', () => {
  it('masks emails and phone-like numbers in any format', () => {
    const out = redactIdentifiers('Call 98765 43210 or +91-98765-43210 or (022) 2345 6789, mail pat.t@example.com');
    expect(out).not.toMatch(/9876|2345|pat\.t@/);
    expect(out).toContain('[email removed]');
    expect(out).toContain('[number removed]');
  });

  it('masks phone numbers written in other scripts', () => {
    expect(redactIdentifiers('मेरा नंबर ९८७६५४३२१० है')).toContain('[number removed]');
    expect(redactIdentifiers('எண் ௯௮௭௬௫௪௩௨௧௦')).toContain('[number removed]');
  });

  it('leaves clinical numbers alone', () => {
    const text = 'Fever for 3 days, BP 140/90, pulse 88, temp 101.5';
    expect(redactIdentifiers(text)).toBe(text);
  });
});

describe('pre-visit triage prompt', () => {
  it('sends the symptoms and age only, with identifiers masked', async () => {
    create.mockResolvedValue(reply({ urgencyLevel: 'Low', chiefComplaint: 'Cough', suggestedQuestions: ['How long?'], recommendedSpecialization: 'General Medicine' }));
    await generatePreVisitSummary('Dry cough for a week. My number is 9876543210, mail me at a@b.com', 34);
    const prompt = sentPrompt();
    expect(prompt).toContain('Patient age: 34 years');
    expect(prompt).toContain('Dry cough for a week');
    expect(prompt).not.toContain('9876543210');
    expect(prompt).not.toContain('a@b.com');
  });

  it('omits the age line when age is unknown, and asks for English output in any language', async () => {
    create.mockResolvedValue(reply({ recommendedSpecialization: 'Cardiology' }));
    await generatePreVisitSummary('सीने में दर्द');
    expect(sentPrompt()).not.toContain('Patient age');
    expect(sentPrompt()).toContain('any language');
    expect(sentPrompt()).toContain('answer in English');
  });

  it('keeps at most three well-formed questions', async () => {
    create.mockResolvedValue(reply({
      recommendedSpecialization: 'Cardiology',
      suggestedQuestions: ['Is it sharp?', 'no question mark here', 'Does it spread?', 'Any fever?', 'Since when?', 'ok?'],
    }));
    const out = await generatePreVisitSummary('chest pain', 40);
    expect(out.suggestedQuestions).toEqual(['Is it sharp?', 'Does it spread?', 'Any fever?']);
  });

  it('fails loudly instead of guessing a specialization', async () => {
    create.mockRejectedValue(new Error('rate limited'));
    await expect(generatePreVisitSummary('chest pain', 40)).rejects.toThrow(/AI Triage Failed/);
  });
});

describe('post-visit summary', () => {
  it('masks identifiers in the doctor notes before sending them', async () => {
    create.mockResolvedValue(reply({ patientSummary: 'ok', medicationSchedule: [] }));
    await generatePostVisitSummary('Start aspirin. Patient phone 9123456780.');
    expect(sentPrompt()).not.toContain('9123456780');
  });

  it('throws on an unusable reply so a visit is never completed with made-up text', async () => {
    create.mockResolvedValue(reply({ nothing: true }));
    await expect(generatePostVisitSummary('notes')).rejects.toThrow(/AI Summary Failed/);
  });
});
