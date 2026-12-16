import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { TEST_DATABASE_URL, TEST_DB_PORT } from './env.mts';

const execAsync = promisify(exec);

// Starts a throwaway in-memory Postgres (PGlite, no Docker needed), and creates the schema in it.
// It is thrown away when the run ends.
export default async function setup() {
  const db = await PGlite.create();
  const server = new PGLiteSocketServer({ db, port: TEST_DB_PORT, host: '127.0.0.1', maxConnections: 100 });
  try {
    await server.start();
  } catch (error: any) {
    throw new Error(`Could not start the test database on port ${TEST_DB_PORT} (is another test run still going?): ${error.message}`);
  }

  try {
    // Async on purpose: the database server runs inside this process, so blocking here (execSync)
    // would stop it from answering Prisma.
    await execAsync('npx prisma db push', {
      cwd: path.resolve(__dirname, '..'),
      env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
    });
  } catch (error: any) {
    await server.stop();
    await db.close();
    throw new Error(`Creating the test database schema failed:\n${error.stdout?.toString() ?? ''}${error.stderr?.toString() ?? ''}`);
  }

  return async () => {
    await server.stop();
    await db.close();
  };
}
