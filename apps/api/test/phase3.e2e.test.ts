import { PDFDocument } from 'pdf-lib';
import { StorageService } from '../src/storage/storage.service';
import { auth, Ctx, makeUser, setupApp } from './helpers';

/**
 * Phase 3: Internal Estimate, Workbook (list, totals, edit, Excel, report PDF) and the single purchase-file PDF
 * (quotations, PO, bill, workbook). Uses district TV so numbers do not mix with other phases.
 */
let ctx: Ctx;
let entityId: string;
let tv: { id: string };
let siteId: string;
let staff: { id: string; token: string };
let admin: { id: string; token: string };
let viewer: { id: string; token: string };
let orderId: string;
let billId: string;

const LINES = [
  { description: 'Cement OPC 53', unit: 'BAG', qty: 100, rate: 380, gstRate: 28, amount: 38000 },
  { description: 'TMT bar 12 mm', unit: 'KG', qty: 500, rate: 62, gstRate: 18, amount: 31000 },
];

const binary = (res: any, cb: any) => {
  const chunks: Buffer[] = [];
  res.on('data', (d: Buffer) => chunks.push(d));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
};

async function samplePdf(text: string) {
  const d = await PDFDocument.create();
  const p = d.addPage([595, 842]);
  p.drawText(text, { x: 60, y: 760, size: 18 });
  return Buffer.from(await d.save());
}

async function itemsList(kind: 'BILL' | 'QUOTATION' = 'BILL', forBillId?: string, vendorName = 'Sri Murugan Hardwares', total = 82220) {
  const storage = ctx.app.get(StorageService);
  const buf = await samplePdf(`${vendorName} ${kind}`);
  const key = `test/p3/${Date.now()}-${Math.random()}.pdf`;
  await storage.put(key, buf, 'application/pdf');
  const file = await ctx.prisma.sourceFile.create({
    data: { originalName: `${kind.toLowerCase()}.pdf`, mime: 'application/pdf', size: buf.length, sha256: `p3${Date.now()}${Math.random()}`, storageKey: key, pageCount: 1, entityId, districtId: tv.id, siteId, uploadedById: staff.id, status: 'DONE', kind, forBillId },
  });
  const data = { header: { vendorName, vendorGstin: '33ABCDE1234F1Z5', billNo: `L${Math.floor(Math.random() * 1e6)}`, billDate: '2026-12-01' }, lines: LINES, charges: [], printed: { grandTotal: total }, pages: [1], supplyType: 'INTRA', overrides: {} };
  return ctx.prisma.bill.create({
    data: {
      fileId: file.id,
      kind,
      pages: [1],
      status: 'REVIEWED',
      path: 'RULES',
      extraction: data as any,
      data: data as any,
      entityId,
      districtId: tv.id,
      siteId,
      vendorName,
      vendorGstin: data.header.vendorGstin,
      billNo: data.header.billNo,
      billDate: new Date(data.header.billDate),
      grandTotal: total,
      orderType: kind === 'BILL' ? 'PO' : null,
      forBillId,
      createdById: staff.id,
      reviewedAt: new Date(),
    },
  });
}

beforeAll(async () => {
  ctx = await setupApp();
  entityId = (await ctx.prisma.entity.findFirstOrThrow({ where: { shortCode: 'AV' } })).id;
  tv = await ctx.prisma.district.findFirstOrThrow({ where: { code: 'TV', entityId } });
  const site = await ctx.http().post('/sites').set(auth(ctx.adminToken)).send({ name: `Tiruvallur School ${Date.now()}`, districtId: tv.id });
  siteId = site.body.id;
  staff = await makeUser(ctx, 'STAFF', ['TV']);
  admin = await makeUser(ctx, 'ADMIN', ['TV']);
  viewer = await makeUser(ctx, 'VIEWER', ['TV']);

  // items list + two quotations really received from stores, then the PO, approved
  const b = await itemsList();
  billId = b.id;
  await itemsList('QUOTATION', b.id, 'Sri Murugan Hardwares', 82220);
  await itemsList('QUOTATION', b.id, 'Lakshmi Traders', 84100);
  await ctx.http().post(`/purchases/${b.id}/requests`).set(auth(staff.token)).send({ vendorName: 'Lakshmi Traders', channel: 'PRINT' });
  const o = await ctx.http().post('/orders/from-bill').set(auth(staff.token)).send({ billId: b.id });
  expect(o.status).toBe(201);
  orderId = o.body.id;
});
afterAll(async () => {
  await ctx.app.close();
});

describe('internal estimate', () => {
  it('is made from the order on the own letterhead, numbered from the EST series', async () => {
    expect((await ctx.http().post(`/orders/${orderId}/estimate`).set(auth(viewer.token))).status).toBe(403);
    const e = await ctx.http().post(`/orders/${orderId}/estimate`).set(auth(staff.token)).send({});
    expect(e.status).toBe(201);
    expect(e.body.number).toMatch(/^AVTV\/EST\/\d\d-\d\d\/\d{4}$/);
    const g = await ctx.http().get(`/estimates/${e.body.id}`).set(auth(staff.token));
    expect(g.body.content.lines).toHaveLength(2);
    // editable, but its date is not
    const content = { ...g.body.content, notes: 'Rates as per items list', lines: [{ ...g.body.content.lines[0], rate: 390 }, g.body.content.lines[1]] };
    const u = await ctx.http().put(`/estimates/${e.body.id}`).set(auth(staff.token)).send({ content, createdAt: '2020-01-01' });
    expect(u.status).toBe(200);
    const after = await ctx.prisma.estimate.findUniqueOrThrow({ where: { id: e.body.id } });
    expect(after.createdAt.toISOString()).toBe(new Date(g.body.createdAt).toISOString());
    const html = await ctx.http().get(`/estimates/${e.body.id}/preview`).set(auth(staff.token));
    expect(html.text).toMatch(/QUOTATION/);
    expect(html.text).not.toMatch(/INTERNAL ESTIMATE|ESTIMATE|NOT A VENDOR QUOTATION/);
    expect(html.text).toMatch(/Rates as per items list/);
  });

  it('prints the header typed on it, with no logo; an admin can keep it for new estimates', async () => {
    const e = await ctx.http().post(`/orders/${orderId}/estimate`).set(auth(staff.token)).send({ marginPct: 3 });
    const g = await ctx.http().get(`/estimates/${e.body.id}`).set(auth(staff.token));
    expect(g.body.defaultHeader.orgName).toBeTruthy();
    const header = { orgName: 'Test Header Org', trustLine: 'Run by the test', address: '1 Test Road\nArani 632301', phones: '04173 222333', email: 'est@example.org', gstin: '33AAAAA0000A1Z5' };
    // staff may type it, but not make it the default
    expect((await ctx.http().put(`/estimates/${e.body.id}`).set(auth(staff.token)).send({ content: { ...g.body.content, header }, saveHeaderAsDefault: true })).status).toBe(403);
    expect((await ctx.http().put(`/estimates/${e.body.id}`).set(auth(staff.token)).send({ content: { ...g.body.content, header } })).status).toBe(200);
    const html = (await ctx.http().get(`/estimates/${e.body.id}/preview`).set(auth(staff.token))).text;
    expect(html).toMatch(/Test Header Org/);
    expect(html).toMatch(/Run by the test/);
    expect(html).toMatch(/04173 222333/);
    expect(html).not.toMatch(/<img /);
    // the title stays an internal estimate
    await ctx.http().put(`/estimates/${e.body.id}`).set(auth(staff.token)).send({ content: { ...g.body.content, header, title: 'QUOTATION' } });
    expect((await ctx.prisma.estimate.findUniqueOrThrow({ where: { id: e.body.id } })).title).toBe('QUOTATION');
    // never a store's name or GSTIN (section 9)
    await ctx.prisma.vendor.upsert({ where: { gstin: '33BBBBB1111B1Z5' }, create: { name: 'Test Store Traders', gstin: '33BBBBB1111B1Z5' }, update: {} });
    for (const bad of [{ ...header, orgName: 'test store traders' }, { ...header, gstin: '33BBBBB1111B1Z5' }]) {
      const r = await ctx.http().put(`/estimates/${e.body.id}`).set(auth(staff.token)).send({ content: { ...g.body.content, header: bad } });
      expect(r.status).toBe(400);
      expect(r.body.message).toMatch(/Test Store Traders/);
    }
    expect((await ctx.http().put(`/estimates/${e.body.id}`).set(auth(admin.token)).send({ content: { ...g.body.content, header }, saveHeaderAsDefault: true })).status).toBe(200);
    const e2 = await ctx.http().post(`/orders/${orderId}/estimate`).set(auth(staff.token)).send({ marginPct: 4 });
    const g2 = await ctx.http().get(`/estimates/${e2.body.id}`).set(auth(staff.token));
    expect(g2.body.defaultHeader.orgName).toBe('Test Header Org');
    expect((await ctx.http().get(`/estimates/${e2.body.id}/preview`).set(auth(staff.token))).text).toMatch(/Test Header Org/);
  });
});

describe('workbook', () => {
  it('gets the lines when the PO is approved; lists, filters and totals them', async () => {
    expect((await ctx.http().post(`/orders/${orderId}/submit`).set(auth(staff.token))).status).toBe(201);
    const a = await ctx.http().post(`/orders/${orderId}/approve`).set(auth(ctx.adminToken));
    expect(a.status).toBe(201);
    const l = await ctx.http().get(`/workbook?siteId=${siteId}`).set(auth(viewer.token));
    expect(l.status).toBe(200);
    expect(l.body.count).toBe(2);
    expect(l.body.rows[0].poNumber).toBe(a.body.number);
    expect(l.body.totals.taxable).toBeCloseTo(69000, 2);
    expect(l.body.totals.gstAmount).toBeCloseTo(38000 * 0.28 + 31000 * 0.18, 1);
    const f = await ctx.http().get(`/workbook?siteId=${siteId}&item=cement`).set(auth(viewer.token));
    expect(f.body.count).toBe(1);
    const t = await ctx.http().get(`/workbook/totals?by=item&siteId=${siteId}`).set(auth(viewer.token));
    expect(t.body.totals.map((x: any) => x.key).sort()).toEqual(['Cement OPC 53', 'TMT bar 12 mm']);
  });

  it('category and remarks are editable (audited); amounts are not; viewers cannot edit', async () => {
    const l = await ctx.http().get(`/workbook?siteId=${siteId}`).set(auth(staff.token));
    const row = l.body.rows[0];
    expect((await ctx.http().put(`/workbook/${row.id}`).set(auth(viewer.token)).send({ category: 'Cement' })).status).toBe(403);
    const u = await ctx.http().put(`/workbook/${row.id}`).set(auth(staff.token)).send({ category: 'Civil', remarks: 'Block A', total: 1 });
    expect(u.status).toBe(200);
    const db = await ctx.prisma.workbookEntry.findUniqueOrThrow({ where: { id: row.id } });
    expect(db.category).toBe('Civil');
    expect(Number(db.total)).toBe(row.total);
    const log = await ctx.prisma.auditLog.findFirst({ where: { entityType: 'WorkbookEntry', entityId: row.id } });
    expect(log).toBeTruthy();
    const c = await ctx.http().get(`/workbook?siteId=${siteId}&category=Civil`).set(auth(staff.token));
    expect(c.body.count).toBe(1);
  });

  it('exports Excel and the report PDF', async () => {
    const x = await ctx.http().get(`/workbook/export.xlsx?siteId=${siteId}`).set(auth(viewer.token)).buffer(true).parse(binary);
    expect(x.status).toBe(200);
    expect(x.body.subarray(0, 2).toString()).toBe('PK');
    const p = await ctx.http().get(`/workbook/report.pdf?siteId=${siteId}`).set(auth(viewer.token)).buffer(true).parse(binary);
    expect(p.status).toBe(200);
    expect(p.body.subarray(0, 4).toString()).toBe('%PDF');
  });

  it('other districts do not see the rows', async () => {
    const other = await makeUser(ctx, 'STAFF', ['KK']);
    const l = await ctx.http().get(`/workbook?siteId=${siteId}`).set(auth(other.token));
    expect(l.body.count).toBe(0);
  });
});

describe('stock register', () => {
  it('shows received items, issues within the balance, cancels with a reason, exports', async () => {
    const st = await ctx.http().get(`/stock?siteId=${siteId}`).set(auth(viewer.token));
    expect(st.status).toBe(200);
    const cement = st.body.rows.find((r: any) => /cement/i.test(r.item));
    expect(cement.received).toBeGreaterThan(0);
    expect(cement.closing).toBe(cement.received);
    // viewers cannot issue; nobody can issue more than the balance
    expect((await ctx.http().post('/stock/issues').set(auth(viewer.token)).send({ siteId, lines: [{ key: cement.key, qty: 1 }] })).status).toBe(403);
    const over = await ctx.http().post('/stock/issues').set(auth(staff.token)).send({ siteId, lines: [{ key: cement.key, qty: cement.closing + 1 }] });
    expect(over.status).toBe(400);
    const ok = await ctx.http().post('/stock/issues').set(auth(staff.token)).send({ siteId, issuedTo: 'Mason team', purpose: 'Block A', lines: [{ key: cement.key, qty: 10 }] });
    expect(ok.status).toBe(201);
    const after = (await ctx.http().get(`/stock?siteId=${siteId}`).set(auth(viewer.token))).body.rows.find((r: any) => r.key === cement.key);
    expect(after.issued).toBe(10);
    expect(after.closing).toBe(cement.received - 10);
    const mv = await ctx.http().get(`/stock/movements?siteId=${siteId}&key=${encodeURIComponent(cement.key)}`).set(auth(viewer.token));
    expect(mv.body.moves[0].kind).toBe('OUT');
    expect(mv.body.balance).toBe(cement.received - 10);
    // a wrong entry is cancelled (kept, not deleted) and the balance comes back
    expect((await ctx.http().post(`/stock/issues/${ok.body.ids[0]}/cancel`).set(auth(staff.token)).send({ reason: '' })).status).toBe(400);
    expect((await ctx.http().post(`/stock/issues/${ok.body.ids[0]}/cancel`).set(auth(staff.token)).send({ reason: 'wrong quantity' })).status).toBe(201);
    const back = (await ctx.http().get(`/stock?siteId=${siteId}`).set(auth(viewer.token))).body.rows.find((r: any) => r.key === cement.key);
    expect(back.closing).toBe(cement.received);
    expect(await ctx.prisma.stockIssue.count({ where: { siteId } })).toBe(1);
    const x = await ctx.http().get(`/stock/export.xlsx?siteId=${siteId}`).set(auth(viewer.token));
    expect(x.status).toBe(200);
    const other = await makeUser(ctx, 'STAFF', ['KK']);
    expect((await ctx.http().get(`/stock?siteId=${siteId}`).set(auth(other.token))).status).toBe(403);
  });
});

describe('purchase file PDF', () => {
  it('holds cover, estimate, quotations, comparison, PO, bill and workbook, in that order', async () => {
    const r = await ctx.http().get(`/orders/${orderId}/purchase-file.pdf`).set(auth(viewer.token)).buffer(true).parse(binary);
    expect(r.status).toBe(200);
    expect(r.body.subarray(0, 4).toString()).toBe('%PDF');
    const doc = await PDFDocument.load(r.body);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(10);
    const job = await ctx.prisma.exportJob.findFirstOrThrow({ where: { kind: 'PURCHASE_FILE', params: { path: ['orderId'], equals: orderId } }, orderBy: { createdAt: 'desc' } });
    const titles = (job.params as any).sections.map((s: any) => s.title);
    // one section per estimate (the header test made two more)
    expect(titles).toEqual([
      'Quotation',
      'Quotation',
      'Quotation',
      'Store quotation 1: original',
      'Store quotation 1: checked data',
      'Store quotation 2: original',
      'Store quotation 2: checked data',
      'Comparison statement',
      'Quotation requests sent',
      'Purchase Order',
      'Bill: original',
      'Bill: checked data',
      'Workbook entries',
    ]);
    const pages = (job.params as any).sections.map((s: any) => s.page);
    expect(pages[0]).toBe(2);
    expect([...pages].sort((a: number, b: number) => a - b)).toEqual(pages);
  });

  it('a purchase with no quotation gets the "No store quotation" page', async () => {
    const b = await itemsList();
    await ctx.http().put(`/purchases/${b.id}/no-quotation`).set(auth(staff.token)).send({ reason: 'Emergency purchase at site; only one shop nearby' });
    const o = await ctx.http().post('/orders/from-bill').set(auth(staff.token)).send({ billId: b.id });
    const r = await ctx.http().get(`/orders/${o.body.id}/purchase-file.pdf`).set(auth(staff.token)).buffer(true).parse(binary);
    expect(r.status).toBe(200);
    const job = await ctx.prisma.exportJob.findFirstOrThrow({ where: { kind: 'PURCHASE_FILE', params: { path: ['orderId'], equals: o.body.id } } });
    expect((job.params as any).sections.map((s: any) => s.title)).toEqual(['No store quotation', 'Purchase Order', 'Bill: original', 'Bill: checked data', 'Workbook entries']);
  });

  it('bulk export runs in the background and is downloadable', async () => {
    const j = await ctx.http().post('/purchase-files/bulk').set(auth(staff.token)).send({ siteId });
    expect(j.status).toBe(201);
    expect(j.body.orders).toBe(1);
    let s: any;
    for (let i = 0; i < 60; i++) {
      s = await ctx.http().get(`/exports/${j.body.id}`).set(auth(staff.token));
      if (s.body.status === 'DONE' || s.body.status === 'FAILED') break;
      await new Promise((r) => setTimeout(r, 500));
    }
    expect(s.body.status).toBe('DONE');
    expect((await ctx.http().get(`/exports/${j.body.id}`).set(auth(viewer.token))).status).toBe(404);
    const d = await ctx.http().get(`/exports/${j.body.id}/download`).set(auth(staff.token)).buffer(true).parse(binary);
    expect(d.body.subarray(0, 4).toString()).toBe('%PDF');
  });
});

describe('internal estimate before the order, and the one-file Excel', () => {
  it('is made from the checked items list, unlocks the order and moves onto it', async () => {
    const b = await itemsList();
    // nothing done yet: no order
    expect((await ctx.http().post('/orders/from-bill').set(auth(staff.token)).send({ billId: b.id })).status).toBe(409);
    expect((await ctx.http().post(`/purchases/${b.id}/estimate`).set(auth(viewer.token))).status).toBe(403);
    const e = await ctx.http().post(`/purchases/${b.id}/estimate`).set(auth(staff.token)).send({});
    expect(e.status).toBe(201);
    expect(e.body.number).toMatch(/^AVTV\/EST\/\d\d-\d\d\/\d{4}$/);
    // a second estimate at bill rate + 10 %: every rate moves, totals are worked out again
    const e2 = await ctx.http().post(`/purchases/${b.id}/estimate`).set(auth(staff.token)).send({ marginPct: 10 });
    expect(e2.status).toBe(201);
    expect(e2.body.number).not.toBe(e.body.number);
    const g2 = await ctx.http().get(`/estimates/${e2.body.id}`).set(auth(staff.token));
    expect(g2.body.content.lines.map((l: any) => l.rate)).toEqual([418, 68.2]);
    expect(g2.body.content.pricing).toEqual({ basis: 'MARGIN', marginPct: 10 });
    const e2Preview = (await ctx.http().get(`/estimates/${e2.body.id}/preview`).set(auth(staff.token))).text;
    expect(e2Preview).not.toMatch(/Rates|PO no\.|Bill rate/);
    expect((await ctx.http().post(`/purchases/${b.id}/estimate`).set(auth(staff.token)).send({ marginPct: 'abc' })).status).toBe(400);
    const st = await ctx.http().get(`/purchases/${b.id}/quotations`).set(auth(staff.token));
    expect(st.body.gate.ok).toBe(true);
    expect(st.body.estimates.map((x: any) => x.rates)).toEqual(['Bill rate', 'Bill rate + 10%']);
    const g = await ctx.http().get(`/estimates/${e.body.id}`).set(auth(staff.token));
    expect(g.body.editable).toBe(true);
    expect(g.body.order).toBeNull();
    expect(g.body.content.lines).toHaveLength(2);
    const html = await ctx.http().get(`/estimates/${e.body.id}/preview`).set(auth(staff.token));
    expect(html.text).toMatch(/QUOTATION/);
    expect(html.text).not.toMatch(/INTERNAL ESTIMATE|ESTIMATE|NOT A VENDOR QUOTATION/);

    const o = await ctx.http().post('/orders/from-bill').set(auth(staff.token)).send({ billId: b.id });
    expect(o.status).toBe(201);
    expect((await ctx.prisma.estimate.findMany({ where: { billId: b.id } })).every((x) => x.orderId === o.body.id)).toBe(true);
    const od = await ctx.http().get(`/orders/${o.body.id}`).set(auth(staff.token));
    expect(od.body.estimates).toHaveLength(2);
    // and it is the first section of the purchase file
    await ctx.http().get(`/orders/${o.body.id}/purchase-file.pdf`).set(auth(staff.token)).buffer(true).parse(binary);
    const job = await ctx.prisma.exportJob.findFirstOrThrow({ where: { kind: 'PURCHASE_FILE', params: { path: ['orderId'], equals: o.body.id } } });
    expect((job.params as any).sections.slice(0, 2).map((x: any) => x.title)).toEqual(['Quotation', 'Quotation']);

    // one Excel: summary, bill, estimate, order and workbook sheets
    const x = await ctx.http().get(`/orders/${o.body.id}/purchase-file.xlsx`).set(auth(viewer.token)).buffer(true).parse(binary);
    expect(x.status).toBe(200);
    const ExcelJS = await import('exceljs');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(x.body);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Summary', 'Bill items', 'Quotation items', 'PO-WO items', 'Workbook']);
    const sum = wb.getWorksheet('Summary')!;
    expect(sum.getRow(2).getCell(7).value).toBe(`${e.body.number}, ${e2.body.number}`);
    expect(wb.getWorksheet('Bill items')!.rowCount).toBe(1 + 2 + 1);
    expect(wb.getWorksheet('Quotation items')!.rowCount).toBe(1 + 2 + 2);

    // the four reports of this purchase: PDF (estimates, bill, order, workbook; no cover, no quotation page)
    const fp = await ctx.http().get(`/purchases/${b.id}/reports.pdf`).set(auth(viewer.token)).buffer(true).parse(binary);
    expect(fp.status).toBe(200);
    expect((await PDFDocument.load(fp.body)).getPageCount()).toBeGreaterThanOrEqual(6);
    const fx = await ctx.http().get(`/orders/${o.body.id}/reports.xlsx`).set(auth(viewer.token)).buffer(true).parse(binary);
    const four = new ExcelJS.Workbook();
    await four.xlsx.load(fx.body);
    expect(four.worksheets.map((w) => w.name)).toEqual(['Quotation 1', 'Quotation 2', 'Bill', 'Purchase order', 'Workbook']);
    const est2 = four.getWorksheet('Quotation 2')!;
    const cells = (ws: any) => { const out: string[] = []; ws.eachRow((r: any) => r.eachCell((c: any) => out.push(String(c.value ?? '')))); return out.join(' | '); };
    expect(cells(est2)).toMatch(/QUOTATION/);
    expect(cells(est2)).not.toMatch(/INTERNAL ESTIMATE|ESTIMATE|NOT A VENDOR QUOTATION/);
    expect(cells(est2)).toMatch(/Bill rate \+ 10%/);
    expect(cells(est2)).toMatch(/Grand total/);
    expect(est2.headerFooter.oddFooter).toMatch(/Page &P of &N/);
    // a purchase without an order has no four reports yet
    const nb = await itemsList();
    expect((await ctx.http().get(`/purchases/${nb.id}/reports.pdf`).set(auth(staff.token))).status).toBe(400);

    const rp = await ctx.http().get(`/purchase-files/export.pdf?siteId=${siteId}`).set(auth(viewer.token)).buffer(true).parse(binary);
    expect(rp.status).toBe(200);
    expect(rp.body.subarray(0, 4).toString()).toBe('%PDF');
    const op = await ctx.http().get(`/orders/${o.body.id}/purchase-report.pdf`).set(auth(viewer.token)).buffer(true).parse(binary);
    expect(op.body.subarray(0, 4).toString()).toBe('%PDF');

    const many = await ctx.http().get(`/purchase-files/export.xlsx?siteId=${siteId}`).set(auth(ctx.adminToken)).buffer(true).parse(binary);
    expect(many.status).toBe(200);
    const wb2 = new ExcelJS.Workbook();
    await wb2.xlsx.load(many.body);
    expect(wb2.getWorksheet('Summary')!.rowCount).toBeGreaterThanOrEqual(1 + 3 + 1);
    expect(wb2.getWorksheet('Workbook')!.rowCount).toBeGreaterThan(2);
  });
});
