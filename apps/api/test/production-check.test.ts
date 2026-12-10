import { productionProblems } from '../src/common/production-check';

const good = {
  NODE_ENV: 'production',
  JWT_SECRET: 'k3Jq9vXr2mTzL8wQpB5nY7cHf4sD1gA6eR0uI-Zx',
  EXTRACTOR_TOKEN: 'e8f1c2d9a7b64e3f',
  WEB_ORIGIN: 'https://po.example.org',
  PUBLIC_WEB_URL: 'https://po.example.org',
  DATABASE_URL: 'postgresql://pow:Strong-Pa55@db:5432/pow',
  STORAGE_DRIVER: 's3',
  S3_ACCESS_KEY: 'a',
  S3_SECRET_KEY: 'b',
  SEED_ADMIN_PASSWORD: 'Another-Strong-1',
} as NodeJS.ProcessEnv;

describe('production configuration check', () => {
  it('passes a complete production configuration', () => {
    expect(productionProblems(good)).toEqual([]);
  });

  it('ignores development', () => {
    expect(productionProblems({ NODE_ENV: 'development' } as NodeJS.ProcessEnv)).toEqual([]);
  });

  it('refuses weak or missing settings, each with how to fix it', () => {
    const p = productionProblems({ ...good, JWT_SECRET: 'dev-only-secret', EXTRACTOR_TOKEN: 'dev-extractor-token', WEB_ORIGIN: 'http://po.example.org', DATABASE_URL: 'postgresql://pow:pow@db/pow', S3_SECRET_KEY: '', SEED_ADMIN_PASSWORD: 'ChangeMe!2026' });
    expect(p).toHaveLength(6);
    expect(p.join(' ')).toMatch(/JWT_SECRET.*EXTRACTOR_TOKEN.*WEB_ORIGIN.*DATABASE_URL.*S3_ACCESS_KEY.*SEED_ADMIN_PASSWORD/s);
  });
});
