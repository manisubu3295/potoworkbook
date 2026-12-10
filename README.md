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

End-to-end browser tests (scan to approved PO, workbook, purchase file; desktop and phone sizes) run against a running stack:

```bash
npm run test:e2e                                   # WEB_URL defaults to http://127.0.0.1:3000
CHROME_PATH=/path/to/chrome npm run test:e2e       # use an installed Chromium instead of `npx playwright install`
```

They create their own test sites and approved orders, so run them on a development or staging database, never production.

## Deploying

See [docs/DEPLOY.md](docs/DEPLOY.md): Docker images for the API/worker and web, `infra/docker-compose.prod.yml` with HTTPS (Caddy) and daily backups kept 30 days, a staging override, and a security checklist. The usability test that must pass before release is in [docs/USABILITY-TEST.md](docs/USABILITY-TEST.md).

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

## How the app is used

1. **Choose the financial year** (April to March). Super Admin sets which years are offered: Settings › Financial years.
2. **Choose the site.** The first time a site is opened, someone fills in its billing name and address, the site (delivery) address and, optionally, an address for sending bills. These are copied onto every new PO, WO and quotation for the site, and can be changed later. Orders already made keep the addresses printed on them.
3. **Purchase Orders or Work Orders**, then **Upload bill**. The bill is read and checked as before.
4. **Quotation step**, needed before the order. Any one of:
   - a real quotation received from a vendor, uploaded and read like a bill;
   - a quotation issued by **another of the client's own organisations**, on that organisation's letterhead and GSTIN (from Settings › Masters), dated the day it is made. Rates can be the bill rate, the bill rate plus a margin, or its own rates, and every line and term can be edited until it is issued;
   - **No quotation obtained**, with a reason.

   "Request one" sends the items read from the uploaded PDF to a store by WhatsApp, email or a printed Request for Quotation (on your letterhead, rates left blank). A comparison statement PDF appears once two or more real quotations are attached. Uploaded quotations whose rates are all the same percentage above or below the bill are flagged for a closer look.
5. **Create the PO / WO.** Every field can be edited, with live totals and auto-save. The order date is set by the system; the bill date comes from the bill. If the bill is older, the order and its PDF say "Ratified after purchase".
6. **Send for approval.** An Admin approves, and the number (for example `AVTM/26-27/0001`) is given at that moment. The lines then go into the Workbook. Admins can amend (R1, R2 …, with a reason) or cancel (the number stays used).
7. **Purchase file.** On the order, "Purchase file PDF" makes one PDF: cover and contents, the Internal Estimate (optional, made from the order on your own letterhead, numbered `AVTM/EST/26-27/0001`, marked "Internal, not a vendor quotation"), the quotations (with original pages and checked data, the comparison and the requests sent, or the "No quotation obtained" page), the PO / WO, the bill (original pages and checked data) and its workbook entries. Each page carries a band with the order number, district, site and store.
8. **Workbook.** Filter by year, site, store, item, category and dates; totals by site, store, item and category; edit category and remarks (audited; amounts follow the order); export to Excel or a report PDF. "Purchase files" makes one PDF for many approved orders in the background.

The app does not make quotations in a vendor's name, backdate any document, or make several quotations at percentage differences from the bill. These rules are in spec section 9 and are enforced on the server.

## Choices made where the spec left room

- Prisma for the database; files are stored on local disk in development and S3 in production.
- The bill reader is a separate Python service, because the PDF, Word and OCR libraries are best in Python. The API calls it over HTTP with a shared token.
- Extraction jobs run on BullMQ (2 attempts, exponential back-off). `QUEUE_INLINE` is for tests and single-box development.
- The Workbook is an inward register only: lines from approved bills. It has no stock issues or balances.
- Integrity rules (spec section 9) are enforced on the server and are not configurable.
- The client's workflow (year, then site, then PO or WO) is the main navigation. The order list, approvals and bills lists remain for office-wide views.
- A site's addresses are copied onto each order when it is made, so changing the site later never changes an approved PDF.
- Quotation numbers come from a separate series per issuing organisation and financial year (`{ENTITY}/QT/{FY}/{SEQ}` by default, editable per organisation).
- Dates on documents are the calendar day in India (IST), whatever the server's clock zone.
- PDFs are rendered by headless Chromium (`CHROMIUM_PATH`; the Docker image provides it).

## Status

- **Phase 0:** done. Scaffold, auth, roles and district scope, masters, the 38 districts, and the numbering engine with its 50-parallel-approvals test.
- **Phase 1:** done. Upload and scan, the reading pipeline, the review screen, bill-reading settings with the accuracy panel, notifications and the eval harness. See the phase notes in the commit message for what is not yet verified.
- **Phase 2:** done. Year and site entry, first-time site setup, the quotation step (organisation quotation, vendor quotation upload, request, no-quotation reason, comparison PDF), PO / WO editor, approval with numbering, amend and cancel with workbook re-sync, header templates with versioned designer and live preview, PDF, share link and attachments.
- **Phase 3:** done. Internal Estimate (editable, real date, EST series), request-for-quotation PDF, Workbook screen (filters, totals, edit, Excel, report PDF), single purchase-file PDF and bulk export. Not yet verified: purchase files with HEIC or DOCX originals (they fall back to a note page if the page images cannot be made), and very large bulk exports.
- **Phase 4:** done. Reports (PO / WO register by district, store-wise and site-wise spend, GST summary by rate and GSTIN, pending approvals, cancelled orders, bill reading by path), each on screen, in Excel and in PDF; Staff see their own orders only. Global search (order number, store, bill number, GSTIN, site, item text, amount and date ranges). Audit log screen with filters, before/after values and Excel export (Staff: own actions). Phone / browser push notifications when `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` are set, alongside the in-app and email ones. Not yet verified: push delivery to a real phone (needs keys and HTTPS).
- **Phase 5:** done, except the usability test with real staff. Playwright end-to-end tests (desktop and phone); production start-up check that refuses weak settings; database-aware health check; graceful shutdown; security headers on the web app; OpenAPI docs off in production unless `DOCS_ENABLED=true`; Dockerfiles for API/worker (with Chromium and Noto fonts) and web; production and staging compose files with HTTPS and daily backups; deployment guide.

### Not verified before release

- **Usability test** with 3 staff users (docs/USABILITY-TEST.md): needs real people on the staging server.
- **Live services:** the Claude AI reader and Google Vision against their real APIs (no keys here), email sending, push to a real phone.
- **Full production stack** started with `infra/docker-compose.prod.yml` on a server with a domain (the images were built and the API image run locally; Caddy's certificate step needs a real domain).
- **Performance targets** (pages under 3 s on 4G, 50 concurrent users, 8-page bill under 3 minutes) have not been load-tested.
- **Safari / iOS 15+** has not been tested; Chrome on desktop and a phone-sized viewport have.
- HEIC and DOCX originals inside the purchase-file PDF.
