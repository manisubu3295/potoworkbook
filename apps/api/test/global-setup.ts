/* Creates a clean test database, applies migrations and seeds it. */
import 'dotenv/config';
import { execSync } from 'child_process';
import { PrismaClient } from '@prisma/client';
import * as path from 'path';

export default async function globalSetup() {
  const testUrl = process.env.TEST_DATABASE_URL;
  if (!testUrl) throw new Error('TEST_DATABASE_URL is not set (see .env.example)');
  const dbName = new URL(testUrl).pathname.slice(1);
  const adminUrl = testUrl.replace(new RegExp(`/${dbName}(\\?|$)`), '/postgres$1');
  const admin = new PrismaClient({ datasources: { db: { url: adminUrl } } });
  const exists = await admin.$queryRawUnsafe<{ n: number }[]>(`SELECT 1 AS n FROM pg_database WHERE datname = '${dbName}'`);
  if (exists.length) {
    await admin.$executeRawUnsafe(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${dbName}' AND pid <> pg_backend_pid()`);
    await admin.$executeRawUnsafe(`DROP DATABASE "${dbName}"`);
  }
  await admin.$executeRawUnsafe(`CREATE DATABASE "${dbName}"`);
  await admin.$disconnect();
  execSync('npx prisma migrate deploy', {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, DATABASE_URL: testUrl },
    stdio: 'pipe',
  });
  const prisma = new PrismaClient({ datasources: { db: { url: testUrl } } });
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { seed } = require('../prisma/seed');
  await seed(prisma, { adminEmail: 'admin@test.local', adminPassword: 'Admin12345', quiet: true });
  await prisma.$disconnect();
}
