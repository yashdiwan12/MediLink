import { prisma } from './db';
import { encryptField, isEncrypted } from './services/crypto';

// One-time (and safe to re-run) migration: encrypts phone numbers that were stored as plaintext
// before field encryption was added. Rows that are already encrypted are left alone.
// Usage: PHONE_ENCRYPTION_KEY="<same key the server uses>" npm run encrypt-phones
async function main() {
  const rows = await prisma.appointment.findMany({
    where: { OR: [{ patientPhone: { not: null } }, { emergencyContactPhone: { not: null } }] },
    select: { id: true, patientPhone: true, emergencyContactPhone: true },
  });

  let updated = 0;
  for (const row of rows) {
    const needsPatient = row.patientPhone !== null && !isEncrypted(row.patientPhone);
    const needsContact = row.emergencyContactPhone !== null && !isEncrypted(row.emergencyContactPhone);
    if (!needsPatient && !needsContact) continue;

    await prisma.appointment.update({
      where: { id: row.id },
      data: {
        ...(needsPatient ? { patientPhone: encryptField(row.patientPhone) } : {}),
        ...(needsContact ? { emergencyContactPhone: encryptField(row.emergencyContactPhone) } : {}),
      },
    });
    updated++;
  }
  console.log(`Encrypted phone numbers on ${updated} of ${rows.length} appointment(s) with a phone on file.`);
}

main()
  .catch((e) => { console.error(e.message || e); process.exit(1); })
  .finally(async () => { await prisma.$disconnect(); });
