import { PrismaClient, Role } from '@prisma/client';
import bcrypt from 'bcrypt';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import dotenv from 'dotenv';

dotenv.config();

const connectionString = process.env.DATABASE_URL;
const pool = new Pool({ connectionString });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

const workingHours = {
  monday: ['09:00-17:00'],
  tuesday: ['09:00-17:00'],
  wednesday: ['09:00-17:00'],
  thursday: ['09:00-17:00'],
  friday: ['09:00-17:00'],
};

const doctors = [
  { email: 'dr.house@medilink.com',    name: 'Dr. Gregory House',    specialization: 'Diagnostic Medicine' },
  { email: 'dr.yang@medilink.com',     name: 'Dr. Cristina Yang',    specialization: 'Cardiology' },
  { email: 'dr.shepherd@medilink.com', name: 'Dr. Derek Shepherd',   specialization: 'Neurology' },
  { email: 'dr.karev@medilink.com',    name: 'Dr. Alex Karev',       specialization: 'Pediatrics' },
  { email: 'dr.grey@medilink.com',     name: 'Dr. Meredith Grey',    specialization: 'General Medicine' },
  { email: 'dr.hunt@medilink.com',     name: 'Dr. Owen Hunt',        specialization: 'Orthopedics' },
  { email: 'dr.torres@medilink.com',   name: 'Dr. Callie Torres',    specialization: 'Orthopedics' },
  { email: 'dr.avery@medilink.com',    name: 'Dr. Jackson Avery',    specialization: 'Dermatology' },
  { email: 'dr.bailey@medilink.com',   name: 'Dr. Miranda Bailey',   specialization: 'General Medicine' },
  { email: 'dr.webber@medilink.com',   name: 'Dr. Richard Webber',   specialization: 'Psychiatry' },
];

async function main() {
  console.log('Seeding database...');

  // Admin accounts cannot be created through public signup, so the seed is how one is made.
  const adminEmail = process.env.ADMIN_EMAIL || 'admin@medilink.com';
  const adminPassword = process.env.ADMIN_PASSWORD;
  if (!adminPassword || adminPassword.length < 8) {
    throw new Error('Set ADMIN_PASSWORD (at least 8 characters) in the environment before seeding.');
  }

  // Demo doctors share one password; override it with SEED_DOCTOR_PASSWORD for anything public.
  const doctorPassword = process.env.SEED_DOCTOR_PASSWORD || 'password123';
  if (!process.env.SEED_DOCTOR_PASSWORD) {
    console.warn('SEED_DOCTOR_PASSWORD not set: demo doctors use the default password "password123".');
  }
  const doctorHash = await bcrypt.hash(doctorPassword, 10);
  const adminHash = await bcrypt.hash(adminPassword, 10);

  for (const doc of doctors) {
    const user = await prisma.user.upsert({
      where: { email: doc.email },
      update: {},
      create: {
        email: doc.email,
        password: doctorHash,
        name: doc.name,
        role: Role.DOCTOR,
      },
    });

    await prisma.doctorProfile.upsert({
      where: { userId: user.id },
      update: {},
      create: {
        userId: user.id,
        specialization: doc.specialization,
        slotDuration: 30,
        workingHours,
      },
    });

    console.log(`✅ ${doc.name} (${doc.specialization})`);
  }

  // Admin account
  const admin = await prisma.user.upsert({
    where: { email: adminEmail },
    update: {},
    create: {
      email: adminEmail,
      password: adminHash,
      name: 'Admin',
      role: Role.ADMIN,
    },
  });
  console.log(`✅ Admin (${admin.email})`);

  console.log('\nDone! Doctor accounts use the demo doctor password; the admin uses ADMIN_PASSWORD.');
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(async () => { await prisma.$disconnect(); });
