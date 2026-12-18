import { auth, Ctx, makeUser, setupApp } from './helpers';
import { renderRfqHtml } from '../src/documents/render';
import { DEFAULT_TEMPLATE_CONFIG } from '../src/templates/default-template';

/**
 * Phase 2: year/site workspace, site setup, the quotation step, PO/WO lifecycle, numbering at approval,
 * workbook on approve/amend/cancel, templates and PDFs. Bills are created directly (no OCR needed).
 */
let ctx: Ctx;
let entityId: string;
let kk: { id: string; code: string };
let siteId: string;
let staff: { id: string; token: string };
let staff2: { id: string; token: string };
let admin2: { id: string; token: string };
let viewer: { id: string; token: string };
let sister: { id: string; shortCode: string };

const LINES = [
  { description: 'Mango Tree (195.5 x 400)', unit: 'CFT', qty: 195.5, rate: 400, gstRate: 18, amount: 78200 },
  { description: 'Ayini Tree', unit: 'CFT', qty: 215.4, rate: 500, gstRate: 18, amount: 107700 },
  { description: 'Transportation', qty: null, rate: null, amount: 13000, gstRate: 18 },
];

async function reviewedBill(opts: { billDate?: string; orderType?: 'PO' | 'WO'; createdById?: string } = {}) {
  const file = await ctx.prisma.sourceFile.create({
    data: { originalName: 'bill.pdf', mime: 'application/pdf', size: 1, sha256: `x${Date.now()}${Math.random()}`, storageKey: 'none', entityId, districtId: kk.id, siteId, uploadedById: opts.createdById ?? staff.id, status: 'DONE' },
  });
  const data = { header: { vendorName: 'S.M. Timber Agency', vendorGstin: '33ACCPH2140J1Z5', billNo: `B${Math.floor(Math.random() * 1e6)}`, billDate: opts.billDate ?? '2026-11-30' }, lines: LINES, charges: [], printed: {}, pages: [1], supplyType: 'INTRA', overrides: {} };
  return ctx.prisma.bill.create({
    data: {
      fileId: file.id,
      status: 'REVIEWED',
      path: 'RULES',
      extraction: data as any,
      data: data as any,
      entityId,
      districtId: kk.id,
      siteId,
      vendorName: data.header.vendorName,
      vendorGstin: data.header.vendorGstin,
      billNo: data.header.billNo,
      billDate: new Date(data.header.billDate),
      grandTotal: 234702,
      orderType: opts.orderType ?? 'PO',
      createdById: opts.createdById ?? staff.id,
    },
  });
}

beforeAll(async () => {
  ctx = await setupApp();
  entityId = (await ctx.prisma.entity.findFirstOrThrow({ where: { shortCode: 'AV' } })).id;
  kk = await ctx.prisma.district.findFirstOrThrow({ where: { code: 'TM', entityId } });
  const site = await ctx.http().post('/sites').set(auth(ctx.adminToken)).send({ name: `Arani School ${Date.now()}`, districtId: kk.id });
  siteId = site.body.id;
  staff = await makeUser(ctx, 'STAFF', ['TM']);
  staff2 = await makeUser(ctx, 'STAFF', ['TM']);
  admin2 = await makeUser(ctx, 'ADMIN', ['TM']);
  viewer = await makeUser(ctx, 'VIEWER', ['TM']);
  const e = await ctx.http().post('/entities').set(auth(ctx.adminToken)).send({ name: 'Amrita Constructions', shortCode: `AC${Date.now() % 1000}`, address: 'Coimbatore', gstin: '33AAAAA0000A1Z5', stateCode: '33' });
  sister = e.body;
});
afterAll(async () => {
  await ctx.app.close();
});

/** The day in India of a stored time. */
const displayDay = (iso: string) => new Date(new Date(iso).getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);

describe('workspace: year, site, first-time setup', () => {
  it('offers the configured financial years', async () => {
    const r = await ctx.http().get('/workspace/years').set(auth(staff.token));
    expect(r.body.options.slice(0, 3).map((o: any) => o.label)).toEqual(['26-27', '27-28', '28-29']);
    expect(r.body.options).toHaveLength(10);
    expect((await ctx.http().put('/settings/workspace').set(auth(staff.token)).send({ span: 5 })).status).toBe(403);
    const s = await ctx.http().put('/settings/workspace').set(auth(ctx.adminToken)).send({ span: 5 });
    expect(s.body.span).toBe(5);
    await ctx.http().put('/settings/workspace').set(auth(ctx.adminToken)).send({ span: 10 });
  });

  it('site setup requires site and billing addresses, validates GSTIN, and is audited', async () => {
    const before = await ctx.http().get('/workspace/sites?fy=26-27').set(auth(staff.token));
    expect(before.body.find((s: any) => s.id === siteId).setupDone).toBe(false);
    expect((await ctx.http().put(`/sites/${siteId}/setup`).set(auth(staff.token)).send({ billingAddress: 'x' })).status).toBe(400);
    expect((await ctx.http().put(`/sites/${siteId}/setup`).set(auth(staff.token)).send({ address: 'Arani Road', billingAddress: 'Amrita Vidyalayam, Arani', billingGstin: 'BAD' })).status).toBe(400);
    expect((await ctx.http().put(`/sites/${siteId}/setup`).set(auth(viewer.token)).send({ address: 'a', billingAddress: 'b' })).status).toBe(403);
    const ok = await ctx.http().put(`/sites/${siteId}/setup`).set(auth(staff.token)).send({ address: 'Arani Road, Arani 632301', billingName: 'Amrita Vidyalayam', billingAddress: 'Arani 632301', billAddress: 'Head office, Coimbatore' });
    expect(ok.status).toBe(200);
    const w = await ctx.http().get(`/workspace/sites/${siteId}?fy=26-27&type=PO`).set(auth(staff.token));
    expect(w.body.site).toMatchObject({ setupDone: true, billingName: 'Amrita Vidyalayam', address: 'Arani Road, Arani 632301' });
    expect(await ctx.prisma.auditLog.findFirst({ where: { entityType: 'Site', entityId: siteId, action: 'SETUP' } })).toBeTruthy();
  });
});

describe('quotation step before PO/WO', () => {
  it('blocks the order until a quotation or a reason is recorded', async () => {
    const b = await reviewedBill();
    const r = await ctx.http().post('/orders/from-bill').set(auth(staff.token)).send({ billId: b.id });
    expect(r.status).toBe(409);
    expect(r.body.fix).toMatch(/quotation/i);
    expect((await ctx.http().put(`/purchases/${b.id}/no-quotation`).set(auth(staff.token)).send({ reason: 'no' })).status).toBe(400);
    await ctx.http().put(`/purchases/${b.id}/no-quotation`).set(auth(staff.token)).send({ reason: 'Emergency purchase at site; only one shop nearby' });
    const s = await ctx.http().get(`/purchases/${b.id}/quotations`).set(auth(staff.token));
    expect(s.body.gate.ok).toBe(true);
    const o = await ctx.http().post('/orders/from-bill').set(auth(staff.token)).send({ billId: b.id });
    expect(o.status).toBe(201);
    const again = await ctx.http().post('/orders/from-bill').set(auth(staff.token)).send({ billId: b.id });
    expect(again.status).toBe(409);
  });

  it('entity quotation: own organisation letterhead only, one per purchase, real date, numbered on issue', async () => {
    const b = await reviewedBill();
    // the organisation that places the order cannot quote to itself
    expect((await ctx.http().post(`/purchases/${b.id}/entity-quotation`).set(auth(staff.token)).send({ issuerEntityId: entityId })).status).toBe(400);
    // unknown issuer (no free-text letterheads)
    expect((await ctx.http().post(`/purchases/${b.id}/entity-quotation`).set(auth(staff.token)).send({ issuerEntityId: 'nope' })).status).toBe(400);
    const c = await ctx.http().post(`/purchases/${b.id}/entity-quotation`).set(auth(staff.token)).send({ issuerEntityId: sister.id, basis: 'MARGIN', marginPct: 5 });
    expect(c.status).toBe(201);
    expect((await ctx.http().post(`/purchases/${b.id}/entity-quotation`).set(auth(staff.token)).send({ issuerEntityId: sister.id })).status).toBe(409);
    const q = await ctx.http().get(`/quotations/${c.body.id}`).set(auth(staff.token));
    expect(q.body.content.lines[0].rate).toBe(420);
    expect(q.body.content.pricing).toEqual({ basis: 'MARGIN', marginPct: 5 });
    // the client cannot set the date, issuer or pricing basis through the content
    const content = { ...q.body.content, docDate: '2020-01-01', pricing: { basis: 'BILL_RATE' }, terms: ['Edited term'], referenceText: 'Phone call with the site engineer', referenceDate: '2026-11-25' };
    await ctx.http().put(`/quotations/${c.body.id}`).set(auth(staff.token)).send({ content, docDate: '2020-01-01' });
    const after = await ctx.prisma.quotation.findUniqueOrThrow({ where: { id: c.body.id } });
    expect((after.content as any).pricing.basis).toBe('MARGIN');
    expect((after.content as any).terms).toEqual(['Edited term']);
    expect((after.content as any).referenceDate).toBe('2026-11-25');
    expect(after.docDate.getFullYear()).toBeGreaterThanOrEqual(2026);
    const iss = await ctx.http().post(`/quotations/${c.body.id}/issue`).set(auth(staff.token));
    expect(iss.body.number).toMatch(/^(QT-\d{8}-\d{4}|QT-\d{3}|\d{2}\/Q)$/);
    // an issued quotation can still be edited: number and date stay, the change is audited
    expect((await ctx.http().get(`/quotations/${c.body.id}`).set(auth(staff.token))).body.canEdit).toBe(true);
    const edit = await ctx.http().put(`/quotations/${c.body.id}`).set(auth(staff.token)).send({ content: { ...content, terms: ['Changed after issue'] } });
    expect(edit.status).toBe(200);
    const issued = await ctx.prisma.quotation.findUniqueOrThrow({ where: { id: c.body.id } });
    expect(issued).toMatchObject({ status: 'ISSUED', number: iss.body.number });
    expect((issued.content as any).terms).toEqual(['Changed after issue']);
    expect(await ctx.prisma.auditLog.count({ where: { entityType: 'Quotation', entityId: c.body.id, action: 'EDIT' } })).toBeGreaterThan(0);
    const s = await ctx.http().get(`/purchases/${b.id}/quotations`).set(auth(staff.token));
    expect(s.body.gate).toMatchObject({ ok: true, entityQuotations: 1 });
    expect(s.body.issuerOptions.map((e: any) => e.id)).not.toContain(entityId);
    const pdf = await ctx.http().get(`/quotations/${c.body.id}/pdf`).set(auth(staff.token)).buffer(true).parse((res: any, cb: any) => {
      const chunks: Buffer[] = [];
      res.on('data', (d: Buffer) => chunks.push(d));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(pdf.status).toBe(200);
    expect(pdf.body.subarray(0, 4).toString()).toBe('%PDF');
    // a comparison needs two real quotations
    expect((await ctx.http().get(`/purchases/${b.id}/comparison.pdf`).set(auth(staff.token))).status).toBe(400);
  });

  it('request quotation builds a WhatsApp link with the items', async () => {
    const b = await reviewedBill();
    expect((await ctx.http().post(`/purchases/${b.id}/requests`).set(auth(staff.token)).send({ vendorName: 'Sri Shop', channel: 'WHATSAPP', phone: '123' })).status).toBe(400);
    const r = await ctx.http().post(`/purchases/${b.id}/requests`).set(auth(staff.token)).send({ vendorName: 'Sri Shop', channel: 'WHATSAPP', phone: '98421 41517' });
    expect(r.body.whatsappUrl).toMatch(/^https:\/\/wa\.me\/919842141517\?text=/);
    expect(r.body.message).toMatch(/Mango Tree/);
    expect(r.body.message).toMatch(/dated the day you issue it/);
  });

  it('a printable request for quotation lists the items from the PDF with blank rates', async () => {
    const b = await reviewedBill();
    const r = await ctx.http().post(`/purchases/${b.id}/requests`).set(auth(staff.token)).send({ vendorName: 'Sri Store', channel: 'PRINT' });
    expect(r.status).toBe(201);
    expect(r.body.whatsappUrl).toBeNull();
    expect(r.body.pdfUrl).toBe(`/purchases/${b.id}/requests/${r.body.id}/pdf`);
    const pdf = await ctx.http().get(r.body.pdfUrl).set(auth(staff.token)).buffer(true).parse((res: any, cb: any) => {
      const chunks: Buffer[] = [];
      res.on('data', (d: Buffer) => chunks.push(d));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(pdf.status).toBe(200);
    expect(pdf.body.subarray(0, 4).toString()).toBe('%PDF');
    // the request is about this purchase only
    const other = await reviewedBill();
    expect((await ctx.http().get(`/purchases/${other.id}/requests/${r.body.id}/pdf`).set(auth(staff.token))).status).toBe(404);
    const html = renderRfqHtml({
      letterhead: { orgName: 'Amrita Vidyalayam' },
      ref: 'AV/RFQ/26-27/X',
      createdAt: new Date(),
      to: { name: 'Sri Store' },
      siteName: 'Site',
      lines: [{ description: 'Mango Tree', unit: 'CFT', qty: 12.5 }],
      template: DEFAULT_TEMPLATE_CONFIG,
    });
    expect(html).toMatch(/REQUEST FOR QUOTATION/);
    expect(html).toMatch(/Mango Tree/);
    expect(html).not.toMatch(/₹\s*\d/);
  });

  it('a vendor quotation upload must belong to a purchase at the same site', async () => {
    const b = await reviewedBill();
    const other = await ctx.http().post('/sites').set(auth(ctx.adminToken)).send({ name: `Other ${Date.now()}`, districtId: kk.id });
    const r = await ctx
      .http()
      .post('/files')
      .set(auth(staff.token))
      .field('entityId', entityId)
      .field('districtId', kk.id)
      .field('siteId', other.body.id)
      .field('kind', 'QUOTATION')
      .field('forBillId', b.id)
      .attach('files', Buffer.from('%PDF-1.4'), 'q.pdf');
    expect(r.status).toBe(400);
  });
});

describe('PO lifecycle', () => {
  let orderId: string;
  let billId: string;

  it('creates a draft from the bill: lines, vendor, site addresses carried over; reference from the estimate', async () => {
    const b = await reviewedBill({ billDate: '2026-11-30' });
    billId = b.id;
    await ctx.http().put(`/purchases/${b.id}/no-quotation`).set(auth(staff.token)).send({ reason: 'Emergency purchase at site' });
    const r = await ctx.http().post('/orders/from-bill').set(auth(staff.token)).send({ billId: b.id });
    orderId = r.body.id;
    const o = await ctx.http().get(`/orders/${orderId}`).set(auth(staff.token));
    expect(o.body).toMatchObject({ status: 'DRAFT', type: 'PO', number: null, billDateLocked: true });
    expect(o.body.content.vendor.name).toBe('S.M. Timber Agency');
    expect(o.body.content.lines).toHaveLength(3);
    // nothing to refer to yet; once an estimate is made it is offered with its own number and date
    expect(o.body.content.referenceDate).toBeNull();
    expect(o.body.referenceOptions).toEqual([]);
    const est = await ctx.http().post(`/orders/${orderId}/estimate`).set(auth(staff.token)).send({});
    expect(est.status).toBe(201);
    const o2 = await ctx.http().get(`/orders/${orderId}`).set(auth(staff.token));
    expect(o2.body.referenceOptions[0]).toMatchObject({ kind: 'ESTIMATE', text: `With reference to quotation ${est.body.number}`, date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
    expect(o.body.content.billTo).toMatchObject({ name: 'Amrita Vidyalayam', address: 'Arani 632301', sendBillsTo: 'Head office, Coimbatore' });
    expect(o.body.content.deliverTo).toMatch(/Arani Road/);
    expect(o.body.totals.grandTotal).toBe(234702);
    expect((await ctx.prisma.bill.findUniqueOrThrow({ where: { id: b.id } })).status).toBe('PO_CREATED');
  });

  it('every field is editable, but not the document date, the bill date (from a bill) or the bill block', async () => {
    const o = await ctx.http().get(`/orders/${orderId}`).set(auth(staff.token));
    const docDate = o.body.docDate;
    const content = { ...o.body.content, title: 'PURCHASE ORDER (URGENT)', indentNo: 'IND-7', bill: { no: 'FAKE', date: '2027-01-01' }, lines: [...o.body.content.lines, { id: 'n1', description: 'Nails', qty: 2, rate: 100, unit: 'KG', gstRate: 18 }] };
    expect((await ctx.http().put(`/orders/${orderId}`).set(auth(staff2.token)).send({ content })).status).toBe(403);
    const r = await ctx.http().put(`/orders/${orderId}`).set(auth(staff.token)).send({ content, docDate: '2020-01-01', billDate: '2027-01-01' });
    expect(r.status).toBe(200);
    const after = await ctx.http().get(`/orders/${orderId}`).set(auth(staff.token));
    expect(after.body.docDate).toBe(docDate);
    expect(after.body.billDate.slice(0, 10)).toBe('2026-11-30');
    expect(after.body.content.bill.no).not.toBe('FAKE');
    expect(after.body.content.title).toBe('PURCHASE ORDER (URGENT)');
    expect(after.body.totals.grandTotal).toBe(234702 + 236);
    // an override needs a reason
    const bad = { ...after.body.content, lines: after.body.content.lines.map((l: any, i: number) => (i === 0 ? { ...l, amountOverride: { value: 1, reason: '' } } : l)) };
    expect((await ctx.http().put(`/orders/${orderId}`).set(auth(staff.token)).send({ content: bad })).status).toBe(400);
  });

  it('submit, then only an admin approves; the number is allocated at approval and the workbook gets the lines', async () => {
    expect((await ctx.http().post(`/orders/${orderId}/approve`).set(auth(ctx.adminToken))).status).toBe(400);
    expect((await ctx.http().post(`/orders/${orderId}/submit`).set(auth(staff.token))).status).toBe(201);
    expect((await ctx.http().post(`/orders/${orderId}/approve`).set(auth(staff.token))).status).toBe(403);
    const a = await ctx.http().post(`/orders/${orderId}/approve`).set(auth(admin2.token));
    expect(a.status).toBe(201);
    expect(a.body.number).toMatch(/^AVTM\/\d\d-\d\d\/\d{4}$/);
    expect((await ctx.http().post(`/orders/${orderId}/approve`).set(auth(admin2.token))).status).toBe(400);
    const rows = await ctx.prisma.workbookEntry.findMany({ where: { orderId } });
    expect(rows).toHaveLength(4);
    expect(rows.every((r) => r.poNumber === a.body.number)).toBe(true);
    const total = rows.reduce((s, r) => s + Number(r.total), 0);
    expect(Math.abs(total - (234702 + 236))).toBeLessThan(1.01);
    const n = await ctx.prisma.notification.findFirst({ where: { userId: staff.id, type: 'ORDER_APPROVED' } });
    expect(n).toBeTruthy();
    // approved: no more edits by staff
    const o = await ctx.http().get(`/orders/${orderId}`).set(auth(staff.token));
    expect((await ctx.http().put(`/orders/${orderId}`).set(auth(staff.token)).send({ content: o.body.content })).status).toBe(403);
  });

  it('an Admin edits the approved order directly: number kept, workbook rebuilt; a Viewer changes only dates', async () => {
    const o = await ctx.http().get(`/orders/${orderId}`).set(auth(ctx.adminToken));
    expect(o.body.canEdit).toBe(true);
    const number = o.body.number;
    const lines = [...o.body.content.lines].reverse();
    const r = await ctx.http().put(`/orders/${orderId}`).set(auth(ctx.adminToken)).send({ content: { ...o.body.content, lines } });
    expect(r.status).toBe(200);
    const after = await ctx.prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(after.number).toBe(number);
    expect(after.status).toBe('APPROVED');
    const rows = await ctx.prisma.workbookEntry.findMany({ where: { orderId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    expect(rows.every((x) => !x.isAdjustment)).toBe(true);
    expect(rows[0].item).toBe(lines[0].description);
    // put the lines back for the tests that follow
    await ctx.http().put(`/orders/${orderId}`).set(auth(ctx.adminToken)).send({ content: o.body.content });

    const viewer = await makeUser(ctx, 'VIEWER', ['TM']);
    expect((await ctx.http().put(`/orders/${orderId}`).set(auth(viewer.token)).send({ content: o.body.content })).status).toBe(403);
    expect((await ctx.http().put(`/orders/${orderId}/dates`).set(auth(viewer.token)).send({ orderDate: '2026-12-01' })).status).toBe(403);
    const d = await ctx.http().put(`/orders/${orderId}/dates`).set(auth(viewer.token)).send({ indentDate: '2026-12-02', referenceDate: '2026-12-03', billDate: '2026-12-05' });
    expect(d.status).toBe(200);
    expect(d.body).toMatchObject({ indentDate: '2026-12-02', referenceDate: '2026-12-03', billDate: '2026-12-05' });
    const wb = await ctx.prisma.workbookEntry.findMany({ where: { orderId } });
    expect(wb.every((x) => x.date.toISOString().slice(0, 10) === '2026-12-05')).toBe(true);
    const po = await ctx.http().put(`/orders/${orderId}/dates`).set(auth(ctx.adminToken)).send({ orderDate: '2026-12-04' });
    expect(po.status).toBe(200);
    expect(displayDay(po.body.docDate)).toBe('2026-12-04');
    expect((await ctx.http().put(`/orders/${orderId}/dates`).set(auth(viewer.token)).send({ indentDate: 'tomorrow' })).status).toBe(400);
    // back to the dates it had, for the tests that follow
    await ctx.prisma.order.update({ where: { id: orderId }, data: { docDate: o.body.docDate, billDate: o.body.billDate, content: o.body.content } });
    if (o.body.billId) await ctx.prisma.bill.update({ where: { id: o.body.billId }, data: { billDate: o.body.billDate } });
    await ctx.prisma.workbookEntry.updateMany({ where: { orderId }, data: { date: o.body.billDate ?? o.body.docDate } });
  });

  it('amend keeps the number, adds R1 and re-syncs the workbook with adjusting entries', async () => {
    const o = await ctx.http().get(`/orders/${orderId}`).set(auth(ctx.adminToken));
    const content = { ...o.body.content, lines: o.body.content.lines.slice(0, 3) };
    expect((await ctx.http().post(`/orders/${orderId}/amend`).set(auth(staff.token)).send({ reason: 'remove nails', content })).status).toBe(403);
    expect((await ctx.http().post(`/orders/${orderId}/amend`).set(auth(ctx.adminToken)).send({ reason: '', content })).status).toBe(400);
    const r = await ctx.http().post(`/orders/${orderId}/amend`).set(auth(ctx.adminToken)).send({ reason: 'Nails returned', content });
    expect(r.body.revision).toBe(1);
    const after = await ctx.http().get(`/orders/${orderId}`).set(auth(ctx.adminToken));
    expect(after.body.number).toBe(o.body.number);
    expect(after.body.revisions).toHaveLength(1);
    const rows = await ctx.prisma.workbookEntry.findMany({ where: { orderId } });
    expect(rows.filter((x) => x.isAdjustment)).toHaveLength(4);
    const net = rows.reduce((s, x) => s + Number(x.total), 0);
    expect(Math.abs(net - 234702)).toBeLessThan(1.01);
  });

  it('PDF renders (A4) with the number', async () => {
    const pdf = await ctx.http().get(`/orders/${orderId}/pdf`).set(auth(viewer.token)).buffer(true).parse((res: any, cb: any) => {
      const chunks: Buffer[] = [];
      res.on('data', (d: Buffer) => chunks.push(d));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.body.subarray(0, 4).toString()).toBe('%PDF');
    const html = await ctx.http().get(`/orders/${orderId}/preview`).set(auth(viewer.token));
    expect(html.text).not.toMatch(/RATIFIED/);
    expect(html.text).toMatch(/-R1/);
    const share = await ctx.http().post(`/orders/${orderId}/share`).set(auth(viewer.token));
    const pub = await ctx.http().get(share.body.path.replace('/api', ''));
    expect(pub.status).toBe(200);
  });

  it('cancel keeps the number, reverses the workbook and frees the bill', async () => {
    const o = await ctx.http().get(`/orders/${orderId}`).set(auth(ctx.adminToken));
    expect((await ctx.http().post(`/orders/${orderId}/cancel`).set(auth(ctx.adminToken)).send({ reason: '' })).status).toBe(400);
    await ctx.http().post(`/orders/${orderId}/cancel`).set(auth(ctx.adminToken)).send({ reason: 'Wrong vendor' });
    const after = await ctx.prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(after.status).toBe('CANCELLED');
    expect(after.number).toBe(o.body.number);
    const net = (await ctx.prisma.workbookEntry.findMany({ where: { orderId } })).reduce((s, x) => s + Number(x.total), 0);
    expect(Math.abs(net)).toBeLessThan(0.01);
    expect((await ctx.prisma.bill.findUniqueOrThrow({ where: { id: billId } })).status).toBe('REVIEWED');
    // a new order for the same bill gets the next number, never the cancelled one
    const n = await ctx.http().post('/orders/from-bill').set(auth(staff.token)).send({ billId });
    await ctx.http().post(`/orders/${n.body.id}/submit`).set(auth(staff.token));
    const a = await ctx.http().post(`/orders/${n.body.id}/approve`).set(auth(ctx.adminToken));
    expect(a.body.number).not.toBe(o.body.number);
  });

  it('WO from a bill uploaded under Work Orders; bill dated today', async () => {
    const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
    const b = await reviewedBill({ orderType: 'WO', billDate: today });
    await ctx.http().put(`/purchases/${b.id}/no-quotation`).set(auth(staff.token)).send({ reason: 'Machine hire booked by phone' });
    const r = await ctx.http().post('/orders/from-bill').set(auth(staff.token)).send({ billId: b.id });
    const o = await ctx.http().get(`/orders/${r.body.id}`).set(auth(staff.token));
    expect(o.body).toMatchObject({ type: 'WO' });
    expect(o.body.content.title).toBe('WORK ORDER');
    const ws = await ctx.http().get(`/workspace/sites/${siteId}?type=WO`).set(auth(staff.token));
    expect(ws.body.purchases.map((p: any) => p.id)).toContain(b.id);
    expect(ws.body.purchases.find((p: any) => p.id === b.id).order.status).toBe('DRAFT');
  });
});

describe('templates', () => {
  it('admins save immutable versions; orders keep the version they were made with', async () => {
    const list = await ctx.http().get(`/templates?entityId=${entityId}`).set(auth(staff.token));
    const t = list.body[0];
    expect((await ctx.http().post(`/templates/${t.id}/versions`).set(auth(staff.token)).send({ config: t.latest.config })).status).toBe(403);
    const before = t.latest.version;
    const v = await ctx.http().post(`/templates/${t.id}/versions`).set(auth(ctx.adminToken)).send({ config: { ...t.latest.config, footer: 'Thank you', theme: { primary: '#000000', accent: 'red', muted: '#666666' } } });
    expect(v.body.version).toBe(before + 1);
    const saved = await ctx.prisma.templateVersion.findUniqueOrThrow({ where: { id: v.body.id } });
    expect((saved.config as any).theme.accent).not.toBe('red');
    expect((await ctx.http().post(`/templates/${t.id}/versions`).set(auth(ctx.adminToken)).send({ config: { ...t.latest.config, columns: { ...t.latest.config.columns, amount: false } } })).status).toBe(400);
    const prev = await ctx.http().post('/templates/preview').set(auth(staff.token)).send({ entityId, config: { ...t.latest.config, footer: 'Preview footer' } });
    expect(prev.text).toMatch(/Preview footer/);
  });
});

describe('orders list', () => {
  it('lists numbered orders in number order, then drafts; filters by order date', async () => {
    const r = await ctx.http().get('/orders?type=PO').set(auth(ctx.adminToken));
    expect(r.status).toBe(200);
    const seqs = r.body.rows.filter((o: any) => o.numberSeq != null).map((o: any) => o.numberSeq);
    expect(seqs).toEqual([...seqs].sort((a: number, b: number) => a - b));
    const firstDraft = r.body.rows.findIndex((o: any) => o.numberSeq == null);
    if (firstDraft >= 0) expect(r.body.rows.slice(firstDraft).every((o: any) => o.numberSeq == null)).toBe(true);
    // a range with no orders, then today's
    expect((await ctx.http().get('/orders?from=2000-01-01&to=2000-01-31').set(auth(ctx.adminToken))).body.total).toBe(0);
    const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
    expect((await ctx.http().get(`/orders?from=${today}&to=${today}`).set(auth(ctx.adminToken))).body.total).toBeGreaterThan(0);
  });
});
