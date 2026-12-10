import 'dotenv/config';

const num = (v: string | undefined, d: number) => (v && !isNaN(+v) ? +v : d);

export const config = {
  env: process.env.NODE_ENV ?? 'development',
  port: num(process.env.PORT, 4000),
  webOrigin: (process.env.WEB_ORIGIN ?? 'http://localhost:3000').split(','),
  publicWebUrl: process.env.PUBLIC_WEB_URL ?? 'http://localhost:3000',
  apiPublicUrl: process.env.API_PUBLIC_URL ?? 'http://localhost:4000',
  jwtSecret: process.env.JWT_SECRET ?? 'dev-only-secret',
  jwtTtlMinutes: num(process.env.JWT_TTL_MINUTES, 480),
  loginMaxAttempts: num(process.env.LOGIN_MAX_ATTEMPTS, 5),
  loginLockMinutes: num(process.env.LOGIN_LOCK_MINUTES, 15),
  redisUrl: process.env.REDIS_URL ?? 'redis://127.0.0.1:6391',
  storage: {
    driver: (process.env.STORAGE_DRIVER ?? 'local') as 'local' | 's3',
    localDir: process.env.LOCAL_STORAGE_DIR ?? './storage-data',
    endpoint: process.env.S3_ENDPOINT,
    region: process.env.S3_REGION ?? 'ap-south-1',
    bucket: process.env.S3_BUCKET ?? 'pow-files',
    accessKey: process.env.S3_ACCESS_KEY ?? '',
    secretKey: process.env.S3_SECRET_KEY ?? '',
    forcePathStyle: (process.env.S3_FORCE_PATH_STYLE ?? 'true') === 'true',
    signedUrlTtl: num(process.env.SIGNED_URL_TTL_SECONDS, 300),
  },
  extractorUrl: process.env.EXTRACTOR_URL ?? 'http://127.0.0.1:8090',
  extractorToken: process.env.EXTRACTOR_TOKEN ?? '',
  geminiKey: process.env.GEMINI_API_KEY ?? '',
  geminiModel: process.env.GEMINI_MODEL || 'gemini-3.8-flash',
  geminiEndpoint: process.env.GEMINI_ENDPOINT || 'https://generativelanguage.googleapis.com',
  chromiumPath: process.env.CHROMIUM_PATH || undefined,
  smtpUrl: process.env.SMTP_URL ?? '',
  mailFrom: process.env.MAIL_FROM ?? 'PO Workbook <no-reply@example.org>',
};
