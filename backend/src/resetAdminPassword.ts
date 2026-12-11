import bcrypt from 'bcrypt';
import { prisma } from './db';

// Sets a new password for an existing ADMIN account (the seed never overwrites existing users).
// Usage: ADMIN_PASSWORD="new-strong-password" npm run reset-admin
// Optional: ADMIN_EMAIL (defaults to admin@medilink.com)
async function main() {
  const email = process.env.ADMIN_EMAIL || 'admin@medilink.com';
  const password = process.env.ADMIN_PASSWORD;

  if (!password || password.length < 8) {
    throw new Error('Set ADMIN_PASSWORD (at least 8 characters) in the environment.');
  }
  if (password === 'password123') {
    throw new Error('Choose a password other than the default.');
  }

  const admin = await prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' }, role: 'ADMIN' } });
  if (!admin) throw new Error(`No ADMIN user found with email ${email}.`);

  await prisma.user.update({ where: { id: admin.id }, data: { password: await bcrypt.hash(password, 10) } });
  console.log(`Password updated for ${admin.email}.`);
}

main()
  .catch((e) => { console.error(e.message || e); process.exit(1); })
  .finally(async () => { await prisma.$disconnect(); });
