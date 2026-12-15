import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import dotenv from 'dotenv';

dotenv.config();

const connectionString = process.env.DATABASE_URL;
// keepAlive lets the driver notice connections that the database silently dropped while it slept,
// and the connect timeout stops a request from hanging forever on a database that never wakes.
const pool = new Pool({ connectionString, keepAlive: true, connectionTimeoutMillis: 30_000 });
// An idle connection that the database closes must not take the whole server down; the pool simply
// opens a fresh one on the next query.
pool.on('error', (err) => console.error('Idle database connection closed (will reconnect):', err.message));
const adapter = new PrismaPg(pool);

export const prisma = new PrismaClient({ adapter });
