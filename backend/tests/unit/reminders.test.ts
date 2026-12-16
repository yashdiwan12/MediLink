import { describe, expect, it } from 'vitest';
import { parseDurationDays } from '../../src/jobs/reminders';

describe('parseDurationDays (how long a prescribed course runs)', () => {
  it.each([
    ['5 days', 5],
    ['1 day', 1],
    ['2 weeks', 14],
    ['1 week', 7],
    ['3 months', 90],
    ['for 10 DAYS', 10],
  ])('%s -> %i days', (text, days) => expect(parseDurationDays(text)).toBe(days));

  it('falls back to 14 days when the duration is missing or free text', () => {
    for (const v of [undefined, null, '', 'as needed', 'until better', 42]) expect(parseDurationDays(v)).toBe(14);
  });
});
