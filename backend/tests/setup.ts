import { afterAll, vi } from 'vitest';

// SAFETY: these tests delete every row in the database between runs. Refuse to continue unless the
// database is the local throwaway one, so a stray DATABASE_URL can never wipe real data.
const url = process.env.DATABASE_URL ?? '';
if (!/@(127\.0\.0\.1|localhost):\d+\//.test(url)) {
  throw new Error('Refusing to run tests: DATABASE_URL is not a local database.');
}

// The AI service is replaced so tests are fast, free and deterministic. redactIdentifiers stays real.
vi.mock('../src/services/ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/ai')>();
  return {
    ...actual,
    generatePreVisitSummary: vi.fn(async () => ({
      urgencyLevel: 'Medium',
      chiefComplaint: 'Chest pain on exertion',
      suggestedQuestions: ['When did the pain start?', 'Does it spread to your arm?'],
      recommendedSpecialization: 'Cardiology',
    })),
    generatePostVisitSummary: vi.fn(async () => ({
      patientSummary: 'Rest, and take your medicine as prescribed.',
      medicationSchedule: [{ medicationName: 'Aspirin', dosage: '75mg', frequency: 'once daily', duration: '30 days' }],
      followUpSteps: ['Come back in two weeks'],
    })),
  };
});

// Close this file's database connections when it finishes, so they do not pile up against the
// throwaway database's connection limit while the next file's worker is starting.
afterAll(async () => {
  const { prisma } = await import('../src/db');
  await prisma.$disconnect();
});
