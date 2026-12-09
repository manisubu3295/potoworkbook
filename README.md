# PO Workbook

Purchase Order and Work Order management for construction sites: scan a vendor bill, check what was read, create the PO or WO with a district-wise number, record the items in the Workbook, export one purchase-file PDF.

| Part | Path | Stack |
|---|---|---|
| Web app (PWA) | `apps/web` | Next.js 14, React, TypeScript, Tailwind |
| API + worker | `apps/api` | NestJS 10, Prisma 5, PostgreSQL, BullMQ on Redis, OpenAPI at `/docs` |
| Shared logic | `packages/core` | GST, totals, amount in words, numbering, extraction checks |
| Bill reader | `services/extractor` | Python FastAPI: PyMuPDF, python-docx, OpenCV, Tesseract (eng + tam), Google Vision (optional) |

## Run locally

```bash
cp .env.example .env            # then fill in the keys you have (see "Reading bills" below)
npm install
npm run infra:up                # postgres, redis, extractor in Docker
npm run db:migrate && npm run db:seed
npm run dev:api                 # http://127.0.0.1:4000, docs at /docs
npm run dev:worker              # reads uploaded bills; without it uploads wait at 0%
npm run dev:web                 # http://127.0.0.1:3000
```

Seed login: `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` from `.env`.

Use `127.0.0.1`, not `localhost`, in host-side URLs: on Windows, Docker Desktop's forwarding for `localhost` (IPv6 `::1`) can hang.

For a single process during development, set `QUEUE_INLINE=true`: the API then reads bills itself and no worker is needed.

Files are stored on disk (`STORAGE_DRIVER=local`) by default. For S3-compatible storage set `STORAGE_DRIVER=s3` and the `S3_*` values. Use an India region (for example AWS `ap-south-1`). The official `minio/minio` image is no longer on Docker Hub, so the `minio` service runs only with `--profile s3` and a `MINIO_IMAGE` you trust.

## Tests

```bash
npm test                 # core unit tests + API tests (needs postgres; the extractor for the reading tests)
npm run eval             # field-level accuracy on fixtures/ per path (rules, OCR); prints actual figures
npm run eval -w apps/api -- --refresh --ocr=google   # same, with Google Vision as the OCR engine
docker compose exec extractor python -m pytest -q /app   # extractor unit tests (Vision mocked)
```

Real client bills sit in `fixtures/files` on the developer's machine only. Their file names contain spaces, and `.gitignore` keeps them out of git. Tests that need them are skipped when they are absent.

## Reading bills

Settings › Bill reading (admins) shows which services are ready, sets the mode and shows accuracy.

**Reading mode** (`RULES_THEN_AI` by default):
1. A typed PDF or a Word file is read from its text.
2. A scan or photo is cleaned up (deskew, background, grid lines) and read by OCR.
3. Every bill goes through the check. Each line is recomputed (qty × rate less discount), then the GST by rate, then the grand total. These must match the printed figures within ₹1, and the vendor, bill number, date and at least one line must be present.
4. A bill that fails the check goes to the AI reader, if it is allowed and a key is set. Its answer is checked the same way and cached by file hash.
5. Otherwise the bill opens for the staff member with whatever was read filled in. The path used is logged per bill.

**OCR engine:**

| Setting | What happens | Data leaves the server? |
|---|---|---|
| `TESSERACT` (default) | Local OCR | No |
| `AUTO` | Tesseract first; only the pages of bills that fail the check are re-read with Google Vision | Only those pages |
| `GOOGLE_VISION` | Every scanned page is read by Google Vision; if Vision fails, Tesseract | Every scanned page |

To enable Google Vision:
1. In Google Cloud, enable the Cloud Vision API and create an API key, or a service account with a JSON key.
2. Put `GOOGLE_VISION_API_KEY=...` in `.env`. For a service account, set `GOOGLE_APPLICATION_CREDENTIALS` to the JSON file mounted in the extractor container.
3. Restart the extractor: `docker compose up -d extractor`.
4. Pick `AUTO` or `GOOGLE_VISION` in Settings › Bill reading. The options stay disabled until the extractor reports a key.

Privacy: Google Vision has no India-region endpoint. Page images are sent to Google for the request; Google's terms say they are not stored. The client must agree before it is switched on.

**AI reader (Claude):** set `ANTHROPIC_API_KEY` for the API and the worker (model `ANTHROPIC_MODEL`, default `claude-opus-5-5`). On a developer machine, `ant auth login` works instead of a key. The AI step can be switched off in settings; bills then never leave the server (unless Vision is on).

**Learning loop:** when a staff member saves a checked bill, the fields they changed are stored per vendor and passed as hints the next time that vendor's bill is read.

## Choices made where the spec left room

- Prisma for the database; files are stored on local disk in development and S3 in production.
- The bill reader is a separate Python service, because the PDF, Word and OCR libraries are best in Python. The API calls it over HTTP with a shared token.
- Extraction jobs run on BullMQ (2 attempts, exponential back-off). `QUEUE_INLINE` is for tests and single-box development.
- The Workbook is an inward register only: lines from approved bills. It has no stock issues or balances.
- Integrity rules (spec section 9) are enforced on the server and are not configurable.

## Status

- **Phase 0:** done. Scaffold, auth, roles and district scope, masters, the 38 districts, and the numbering engine with its 50-parallel-approvals test.
- **Phase 1:** done. Upload and scan, the reading pipeline, the review screen, bill-reading settings with the accuracy panel, notifications and the eval harness. See the phase notes in the commit message for what is not yet verified.
- **Phases 2–5:** pending. Screens from later phases show a "coming in phase N" page.
