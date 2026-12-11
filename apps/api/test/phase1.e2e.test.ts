import * as fs from 'fs';
import * as path from 'path';
import { auth, Ctx, makeUser, setupApp } from './helpers';
import { ExtractionQueue } from '../src/extraction/queue.service';

/**
 * Phase 1: upload -> background extraction -> review -> corrections.
 * Needs the extractor service (docker compose up extractor). AI is off in tests (no API key).
 */
const FIX = path.resolve(__dirname, '../../../fixtures/files');
let ctx: Ctx;
let entityId: string;
let kk: { id: string };
let siteId: string;
let staff: { id: string; token: string };
let staff2: { id: string; token: string };
let viewer: { token: string };
let extractorUp = false;

beforeAll(async () => {
  ctx = await setupApp();
  entityId = (await ctx.prisma.entity.findFirstOrThrow()).id;
  kk = await ctx.prisma.district.findFirstOrThrow({ where: { code: 'KK' } });
  const site = await ctx.http().post('/sites').set(auth(ctx.adminToken)).send({ name: `Nagercoil School ${Date.now()}`, districtId: kk.id });
  siteId = site.body.id;
  staff = await makeUser(ctx, 'STAFF', ['KK']);
  staff2 = await makeUser(ctx, 'STAFF', ['KK']);
  viewer = await makeUser(ctx, 'VIEWER', ['KK']);
  extractorUp = await fetch(`${process.env.EXTRACTOR_URL ?? 'http://127.0.0.1:8090'}/health`).then((r) => r.ok).catch(() => false);
});
afterAll(async () => {
  await ctx.app.close();
});

const upload = (token: string, file: string, fields: Record<string, string> = {}) => {
  let r = ctx.http().post('/files').set(auth(token)).field('entityId', entityId).field('districtId', kk.id).field('siteId', siteId);
  for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
  return r.attach('files', path.join(FIX, file));
};
const drain = () => ctx.app.get(ExtractionQueue).drain();

describe('upload rules', () => {
  it('viewers cannot upload', async () => {
    const r = await ctx.http().post('/files').set(auth(viewer.token)).field('entityId', entityId).field('districtId', kk.id).field('siteId', siteId).attach('files', Buffer.from('%PDF-1.4'), 'a.pdf');
    expect(r.status).toBe(403);
  });

  it('refuses a district the user does not cover', async () => {
    const other = await ctx.prisma.district.findFirstOrThrow({ where: { code: 'CH' } });
    const r = await ctx.http().post('/files').set(auth(staff.token)).field('entityId', entityId).field('districtId', other.id).field('siteId', siteId).attach('files', path.join(FIX, 'timber_bill.pdf'));
    expect(r.status).toBe(403);
    expect(r.body.fix).toBeTruthy();
  });

  it('refuses unsupported file types with a friendly message', async () => {
    const r = await ctx.http().post('/files').set(auth(staff.token)).field('entityId', entityId).field('districtId', kk.id).field('siteId', siteId).attach('files', Buffer.from('hello'), 'notes.txt');
    expect(r.status).toBe(400);
    expect(r.body.fix).toMatch(/PDF/);
  });
});

describe('extraction pipeline', () => {
  let billId: string;

  it('reads a typed bill with rules and passes the gate', async () => {
    if (!extractorUp) return console.warn('extractor not running: skipped');
    const r = await upload(staff.token, 'timber_bill.pdf', { note: 'teak for doors' });
    expect(r.status).toBe(201);
    const fileId = r.body.files[0].id;
    expect(r.body.files[0].sha256).toMatch(/^[0-9a-f]{64}$/);
    await drain();
    const f = await ctx.http().get(`/files/${fileId}`).set(auth(staff.token));
    expect(f.body.status).toBe('DONE');
    expect(f.body.bills).toHaveLength(1);
    billId = f.body.bills[0].id;
    const b = await ctx.http().get(`/bills/${billId}`).set(auth(staff.token));
    expect(b.body.status).toBe('NEEDS_REVIEW');
    expect(b.body.path).toBe('RULES');
    expect(b.body.gate.ok).toBe(true);
    expect(Number(b.body.grandTotal)).toBe(57407);
    expect(b.body.canEdit).toBe(true);
    expect(b.body.logs.map((l: any) => l.path)).toContain('RULES');
    // original kept, downloadable via short-lived link
    const d = await ctx.http().get(`/files/${fileId}/download`).set(auth(staff.token));
    expect(d.body.url).toContain('/files/signed/');
    const token = d.body.url.split('/files/signed/')[1];
    const raw = await ctx.http().get(`/files/signed/${token}`);
    expect(raw.status).toBe(200);
    expect(raw.body.length).toBe(fs.statSync(path.join(FIX, 'timber_bill.pdf')).size);
    // notification sent
    const n = await ctx.http().get('/notifications/unread-count').set(auth(staff.token));
    expect(n.body.count).toBeGreaterThan(0);
  });

  it('combines the bills of one store in a PDF into one purchase, keeping every bill (multi-page bills merged)', async () => {
    if (!extractorUp) return;
    const r = await upload(staff.token, 'hardware_multi.pdf');
    await drain();
    const f = await ctx.http().get(`/files/${r.body.files[0].id}`).set(auth(staff.token));
    expect(f.body.bills).toHaveLength(1);
    const b = await ctx.http().get(`/bills/${f.body.bills[0].id}`).set(auth(staff.token));
    const parts = b.body.data.parts as { billNo: string; pages: number[] }[];
    expect(parts).toHaveLength(6);
    expect(parts.map((p) => p.pages.length).sort()).toEqual([1, 1, 1, 1, 2, 2]);
    expect(b.body.data.pages).toHaveLength(8);
    // every line remembers the bill it came from
    expect(b.body.data.lines.every((l: any) => parts.some((p) => p.billNo === l.billRef))).toBe(true);
    expect(b.body.billNo.split(', ')).toHaveLength(6);
  }, 300_000);

  it('serves page images for the review screen', async () => {
    if (!extractorUp) return;
    const b = await ctx.http().get(`/bills/${billId}`).set(auth(staff.token));
    const img = await ctx.http().get(`/files/${b.body.file.id}/pages/1`).set(auth(staff.token));
    expect(img.status).toBe(200);
    expect(img.headers['content-type']).toBe('image/png');
  });

  it('only the uploader (or an admin) edits a bill; edits are audited; the original extraction stays', async () => {
    if (!extractorUp) return;
    const b = await ctx.http().get(`/bills/${billId}`).set(auth(staff.token));
    const data = b.body.data;
    data.header.vendorName = 'S.M. Timber Agency (Main)';
    const denied = await ctx.http().put(`/bills/${billId}`).set(auth(staff2.token)).send({ data });
    expect(denied.status).toBe(403);
    const ok = await ctx.http().put(`/bills/${billId}`).set(auth(staff.token)).send({ data });
    expect(ok.status).toBe(200);
    const after = await ctx.http().get(`/bills/${billId}`).set(auth(staff.token));
    expect(after.body.vendorName).toBe('S.M. Timber Agency (Main)');
    expect(after.body.extraction.header.vendorName).not.toBe('S.M. Timber Agency (Main)');
    const audit = await ctx.prisma.auditLog.findFirst({ where: { entityType: 'Bill', entityId: billId, action: 'EDIT' } });
    expect(audit).toBeTruthy();
  });

  it('keeps line overrides (with reason), confirmed fields and the total choice; totals use the override', async () => {
    if (!extractorUp) return;
    const b = await ctx.http().get(`/bills/${billId}`).set(auth(staff.token));
    const data = b.body.data;
    const before = Number(b.body.grandTotal);
    const amt = data.lines[0].qty != null ? Math.round(data.lines[0].qty * data.lines[0].rate * 100) / 100 : data.lines[0].amount;
    data.lines[0].amountOverride = { value: amt + 100, reason: 'as printed' };
    data.confirmed = ['header.billNo', 'line:l0:qty', 42];
    data.totalChoice = 'COMPUTED';
    const ok = await ctx.http().put(`/bills/${billId}`).set(auth(staff.token)).send({ data });
    expect(ok.status).toBe(200);
    const after = await ctx.http().get(`/bills/${billId}`).set(auth(staff.token));
    expect(after.body.data.lines[0].amountOverride).toMatchObject({ value: amt + 100, reason: 'as printed' });
    expect(after.body.data.confirmed).toEqual(['header.billNo', 'line:l0:qty']);
    expect(after.body.data.totalChoice).toBe('COMPUTED');
    expect(Number(after.body.grandTotal)).toBeGreaterThan(before + 99);
    // put it back for the later tests
    delete data.lines[0].amountOverride;
    await ctx.http().put(`/bills/${billId}`).set(auth(staff.token)).send({ data });
  });

  it('review records corrections for the learning loop and suggests a vendor', async () => {
    if (!extractorUp) return;
    const r = await ctx.http().post(`/bills/${billId}/review`).set(auth(staff.token)).send({});
    expect(r.status).toBe(201);
    expect(r.body.corrections).toBeGreaterThan(0);
    expect(r.body.suggestVendor.name).toBe('S.M. Timber Agency (Main)');
    const c = await ctx.prisma.vendorCorrection.findMany({ where: { billId } });
    expect(c.find((x) => x.field === 'header.vendorName')?.corrected).toBe('S.M. Timber Agency (Main)');
  });

  it('warns about a duplicate bill and allows it only when confirmed', async () => {
    if (!extractorUp) return;
    const r = await upload(staff.token, 'timber_bill.pdf');
    expect(r.body.files[0].sameFileUploadedBefore).toBeTruthy();
    await drain();
    const f = await ctx.http().get(`/files/${r.body.files[0].id}`).set(auth(staff.token));
    const id = f.body.bills[0].id;
    const b = await ctx.http().get(`/bills/${id}`).set(auth(staff.token));
    expect(b.body.duplicateOf?.id).toBe(billId);
    // align with the reviewed bill so the duplicate check matches on all four keys
    const data = b.body.data;
    const dup = await ctx.http().post(`/bills/${id}/review`).set(auth(staff.token)).send({ data });
    expect(dup.status).toBe(409);
    expect(dup.body.duplicateOf.id).toBe(billId);
    expect(dup.body.fix).toMatch(/save this one too/);
    const forced = await ctx.http().post(`/bills/${id}/review`).set(auth(staff.token)).send({ confirmDuplicate: true });
    expect(forced.status).toBe(201);
    // asked once only: saving either copy again goes straight through
    expect((await ctx.http().post(`/bills/${id}/review`).set(auth(staff.token)).send({ data })).status).toBe(201);
    expect((await ctx.http().post(`/bills/${billId}/review`).set(auth(staff.token)).send({})).status).toBe(201);
  });

  it('requires the key fields before a bill counts as checked', async () => {
    if (!extractorUp) return;
    const r = await upload(staff.token, 'photo_bill.jpg');
    await drain();
    const f = await ctx.http().get(`/files/${r.body.files[0].id}`).set(auth(staff.token));
    const id = f.body.bills[0].id;
    const b = await ctx.http().get(`/bills/${id}`).set(auth(staff.token));
    const data = b.body.data;
    data.header.billNo = '';
    const res = await ctx.http().post(`/bills/${id}/review`).set(auth(staff.token)).send({ data });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/bill number/);
  }, 300_000);

  it('MANUAL mode skips reading and opens a blank form', async () => {
    if (!extractorUp) return;
    await ctx.http().put('/settings/extraction').set(auth(ctx.adminToken)).send({ mode: 'MANUAL' });
    try {
      const r = await upload(staff.token, 'timber_quotation.pdf', { kind: 'QUOTATION' });
      await drain();
      const f = await ctx.http().get(`/files/${r.body.files[0].id}`).set(auth(staff.token));
      const b = await ctx.http().get(`/bills/${f.body.bills[0].id}`).set(auth(staff.token));
      expect(b.body.path).toBe('MANUAL');
      expect(b.body.kind).toBe('QUOTATION');
      expect(b.body.data.lines).toHaveLength(0);
    } finally {
      await ctx.http().put('/settings/extraction').set(auth(ctx.adminToken)).send({ mode: 'RULES_THEN_AI' });
    }
  });

  it('lists bills only in the user\'s districts and the dashboard counts them', async () => {
    const other = await makeUser(ctx, 'STAFF', ['CH']);
    const mine = await ctx.http().get('/bills').set(auth(staff.token));
    const theirs = await ctx.http().get('/bills').set(auth(other.token));
    expect(theirs.body.total).toBe(0);
    if (extractorUp) expect(mine.body.total).toBeGreaterThan(0);
    const d = await ctx.http().get('/dashboard').set(auth(staff.token));
    expect(d.status).toBe(200);
    expect(d.body.counts).toHaveProperty('needsReview');
    if (extractorUp) {
      const b = mine.body.rows[0];
      expect((await ctx.http().get(`/bills/${b.id}`).set(auth(other.token))).status).toBe(403);
    }
  });
});

describe('settings', () => {
  it('only admins change extraction settings; values are validated', async () => {
    expect((await ctx.http().put('/settings/extraction').set(auth(staff.token)).send({ mode: 'AI_ONLY' })).status).toBe(403);
    expect((await ctx.http().put('/settings/extraction').set(auth(ctx.adminToken)).send({ mode: 'MAGIC' })).status).toBe(400);
    // the old Google Vision setting is ignored, not stored
    const ok = await ctx.http().put('/settings/extraction').set(auth(ctx.adminToken)).send({ ocrEngine: 'GOOGLE_VISION' });
    expect(ok.status).toBe(200);
    expect(ok.body.ocrEngine).toBeUndefined();
  });

  it('reports which reading services are ready, and warns when the AI reader has no key', async () => {
    await ctx.http().put('/settings/extraction').set(auth(ctx.adminToken)).send({ aiEnabled: true });
    const r = await ctx.http().get('/extraction/status').set(auth(ctx.adminToken));
    expect(r.status).toBe(200);
    expect(r.body.extractorOnline).toBe(extractorUp);
    expect(r.body.googleVision).toBeUndefined();
    expect(r.body.ai).toBe(false);
    expect(r.body.warnings.join(' ')).toMatch(/no GEMINI_API_KEY is set/);
  });

  it('accuracy stats are for admins and viewers, not staff', async () => {
    expect((await ctx.http().get('/extraction/stats').set(auth(staff.token))).status).toBe(403);
    const r = await ctx.http().get('/extraction/stats?days=30').set(auth(viewer.token));
    expect(r.status).toBe(200);
    expect(r.body.days).toBe(30);
    if (extractorUp) {
      expect(r.body.bills).toBeGreaterThan(0);
      expect(r.body.finalPath.length).toBeGreaterThan(0);
      expect(r.body.reviewed).toBeGreaterThanOrEqual(r.body.reviewedWithoutEdits);
    }
  });
});
