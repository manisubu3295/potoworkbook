/*
 * Creates a fresh, separate database for load / chaos testing (default: pow_load),
 * applies migrations and seeds it. Never touches the main database.
 *   node scripts/load/setup-db.js            (reads apps/api/.env for the server address)
 */
const path = require('path');
const { execSync } = require('child_process');
const apiDir = path.resolve(__dirname, '../../apps/api');
require(require.resolve('dotenv', { paths: [apiDir] })).config({ path: path.join(apiDir, '.env') });
const { PrismaClient } = require(require.resolve('@prisma/client', { paths: [apiDir] }));

const DB = process.env.LOAD_DB_NAME || 'pow_load';
if (!/^pow_(load|stress|chaos)\w*$/.test(DB)) throw new Error(`Refusing to recreate "${DB}": name must start with pow_load / pow_stress / pow_chaos`);
const base = new URL(process.env.DATABASE_URL);
const loadUrl = new URL(base); loadUrl.pathname = '/' + DB;
const adminUrl = new URL(base); adminUrl.pathname = '/postgres';

(async () => {
  const admin = new PrismaClient({ datasources: { db: { url: adminUrl.toString() } } });
  await admin.$executeRawUnsafe(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${DB}' AND pid <> pg_backend_pid()`);
  await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${DB}"`);
  await admin.$executeRawUnsafe(`CREATE DATABASE "${DB}"`);
  await admin.$disconnect();
  execSync('npx prisma migrate deploy', { cwd: apiDir, env: { ...process.env, DATABASE_URL: loadUrl.toString() }, stdio: 'pipe' });
  require(require.resolve('ts-node', { paths: [apiDir] })).register({ transpileOnly: true, project: path.join(apiDir, 'tsconfig.json') });
  const { seed } = require(path.join(apiDir, 'prisma/seed'));
  const prisma = new PrismaClient({ datasources: { db: { url: loadUrl.toString() } } });
  await seed(prisma, { adminEmail: 'superadmin@load.local', adminPassword: 'LoadAdmin!2026', quiet: true });
  await prisma.$disconnect();
  console.log(`Ready: database ${DB}, super admin superadmin@load.local`);
})().catch((e) => { console.error(e); process.exit(1); });
