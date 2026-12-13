# Deploying PO Workbook

One Linux server (4 vCPU, 8 GB RAM, 100 GB disk is enough for 50 users and 20,000 bills a year) in an **India region**, with Docker and Docker Compose. Files go to an S3-compatible bucket in the same region, or stay on the server volume.

## First install

```bash
git clone <repo> pow && cd pow
cp infra/.env.production.example infra/.env.production
# fill in every value: DOMAIN, JWT_SECRET (openssl rand -base64 48), EXTRACTOR_TOKEN (openssl rand -hex 24),
# POSTGRES_PASSWORD, SEED_ADMIN_PASSWORD, S3_*; optional GEMINI_API_KEY, SMTP_URL, VAPID_* keys
docker compose -f infra/docker-compose.prod.yml --env-file infra/.env.production up -d --build
docker compose -f infra/docker-compose.prod.yml --env-file infra/.env.production exec api npm run seed -w apps/api
```

- Point the domain's DNS A record at the server before starting; Caddy then gets the HTTPS certificate by itself. Ports 80 and 443 must be open; nothing else needs to be.
- The API refuses to start in production when a required value is missing or weak. It lists each problem and how to fix it.
- Database migrations run automatically when the API container starts.
- Sign in with `SEED_ADMIN_EMAIL` and change the password at once (Settings › My account), then turn on two-step sign-in.

## Staging

Same files plus the staging override, with its own env file and domain (for example `staging.po.example.org`):

```bash
cp infra/.env.staging.example infra/.env.staging   # fill in
docker compose -f infra/docker-compose.prod.yml -f infra/docker-compose.staging.yml --env-file infra/.env.staging up -d --build
```

Staging keeps its own database and files (separate project name and volumes), shows the OpenAPI docs at `/api/docs`, and keeps backups 7 days.

## Updating

```bash
git pull
docker compose -f infra/docker-compose.prod.yml --env-file infra/.env.production up -d --build
```

Run the end-to-end tests against staging before production: `WEB_URL=https://staging.po.example.org npm run test:e2e`. They make their own test sites and orders, so never point them at production.

## Backups (daily, 30 days)

The `backup` service runs at 01:30 IST and writes to `BACKUP_DIR` (default `infra/backups`):
- `db-YYYY-MM-DD.dump`: the whole database (custom format)
- `files-YYYY-MM-DD.tar.gz`: stored files, when `STORAGE_DRIVER=local`. With S3, turn on bucket versioning and a 30-day lifecycle rule in the bucket itself.

Copy `BACKUP_DIR` to a second place (another server or bucket in India) every day. Test a restore every quarter:

```bash
docker compose -f infra/docker-compose.prod.yml --env-file infra/.env.production exec backup \
  pg_restore -h postgres -U "$PGUSER" -d "$PGDATABASE" --clean --if-exists /backups/db-YYYY-MM-DD.dump
```

## Security checklist

- HTTPS only (Caddy redirects HTTP and sends HSTS). Session cookie is `Secure`, `HttpOnly`, `SameSite=Lax`.
- Passwords: bcrypt; 5 wrong attempts lock the account for 15 minutes (`LOGIN_MAX_ATTEMPTS`, `LOGIN_LOCK_MINUTES`); sign-in is rate-limited per address.
- Sessions expire after `JWT_TTL_MINUTES` (default 8 hours). Optional two-step sign-in (TOTP) per user.
- Every API call checks role and district on the server.
- The audit log cannot be updated or deleted at database level. Keep backups 8 years if the audit retention rule applies to them.
- File links are signed and expire after `SIGNED_URL_TTL_SECONDS` (default 5 minutes). Original files are never changed and keep their SHA-256.
- Storage: use an encrypted bucket (S3 default encryption) or an encrypted server disk.
- The AI reader (Gemini Flash) sends page images to Google. It is off unless GEMINI_API_KEY is set, and the AI step can be switched off in Settings › Bill reading.

## Load, stress and chaos tests

`scripts/load/` tests the API the way production meets it. Run it on a staging box or a PC, never against production: it creates its own `pow_load` database and stops/starts the Docker containers during the chaos test.

```bash
node scripts/load/setup-db.js                      # fresh pow_load database (never touches pow)
# start an API on :4100 and a worker with DATABASE_URL=.../pow_load and REDIS_URL=redis://127.0.0.1:6391/1
node scripts/load/run.js setup                     # 10 admins, 10 staff, 2 viewers, all signed in
node scripts/load/run.js concurrency               # double taps, 60 approvals at once, stock races, numbering
node scripts/load/run.js abuse                     # 50 malformed / hostile requests, size limits, access control
node scripts/load/run.js load                      # 22 users, realistic mix, 90 s
RATE_LIMIT_PER_MINUTE=100000000 (on the API)  node scripts/load/run.js stress   # ramp 25 to 400 clients
node scripts/load/run.js volume                    # 25k bills, 8k orders, then the heavy pages and exports
node scripts/load/run.js ratelimit                 # sign-in limit, per-user limit, lockout
node scripts/load/run.js chaos                     # Redis, Postgres and the extractor stopped under load
```

Results are written to `scripts/load/results/`.

What the API does when something breaks:
- Database down or restarting: requests answer 503 "The database is not answering just now" at once (no hang); the API recovers by itself when it is back.
- Redis down: pages keep working; uploads are saved and answered normally, and the worker queues them when Redis returns (sweep every minute).
- Bill reader (extractor) down: the worker retries for about 2½ minutes, then the bill falls back to manual entry with a plain message.
- Rate limits count per signed-in user, so many staff behind one office connection do not share one allowance.

## Health and logs

- `GET /api/health` returns `{ ok: true, db: true }` while the database answers; Docker restarts unhealthy containers.
- `docker compose -f infra/docker-compose.prod.yml logs -f api worker` for application logs.
