import { config } from './config';

/**
 * Settings that must be right before the API or worker starts in production. Each problem is listed with
 * how to fix it, and the process refuses to start rather than run with a weak default.
 */
export function productionProblems(env: NodeJS.ProcessEnv = process.env): string[] {
  if ((env.NODE_ENV ?? 'development') !== 'production') return [];
  const p: string[] = [];
  const secret = env.JWT_SECRET ?? '';
  if (secret.length < 32 || /dev-only|change-me|changeme|secret$/i.test(secret)) p.push('JWT_SECRET must be a random value of at least 32 characters (for example: openssl rand -base64 48).');
  if (!env.EXTRACTOR_TOKEN || env.EXTRACTOR_TOKEN === 'dev-extractor-token') p.push('EXTRACTOR_TOKEN must be set to a random value shared with the extractor service.');
  const origins = (env.WEB_ORIGIN ?? '').split(',').filter(Boolean);
  if (!origins.length || origins.some((o) => !o.startsWith('https://'))) p.push('WEB_ORIGIN must list the https:// address(es) of the web app.');
  if (!(env.PUBLIC_WEB_URL ?? '').startsWith('https://')) p.push('PUBLIC_WEB_URL must be the https:// address of the web app (used in emails and share links).');
  if (!env.DATABASE_URL || /pow:pow@/.test(env.DATABASE_URL)) p.push('DATABASE_URL must use a real password, not the development one.');
  if ((env.STORAGE_DRIVER ?? 'local') === 's3' && (!env.S3_ACCESS_KEY || !env.S3_SECRET_KEY)) p.push('S3_ACCESS_KEY and S3_SECRET_KEY are needed when STORAGE_DRIVER=s3.');
  if ((env.SEED_ADMIN_PASSWORD ?? '') === 'ChangeMe!2026') p.push('SEED_ADMIN_PASSWORD is still the example value; change it (and the admin password after first sign-in).');
  return p;
}

export function assertProductionConfig() {
  const p = productionProblems();
  if (!p.length) return;
  // eslint-disable-next-line no-console
  console.error(`Refusing to start in production:\n  - ${p.join('\n  - ')}`);
  process.exit(1);
}

export const docsEnabled = () => (process.env.DOCS_ENABLED ?? (config.env === 'production' ? 'false' : 'true')) === 'true';
