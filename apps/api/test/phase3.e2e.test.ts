import { PDFDocument } from 'pdf-lib';
import { StorageService } from '../src/storage/storage.service';
import { DocumentsService } from '../src/documents/documents.service';
import { buildComparison } from '../src/quotations/comparison';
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

async function itemsList(kind: 'BILL' | 'QUOTATION' = 'BILL', forBillId?: string, vendorName = 'Sri Murugan Hardwares', total = 82220, purchaseSiteId = siteId, purchaseDistrictId = tv.id) {
  const storage = ctx.app.get(StorageService);
  const buf = await samplePdf(`${vendorName} ${kind}`);
  const key = `test/p3/${Date.now()}-${Math.random()}.pdf`;
  await storage.put(key, buf, 'application/pdf');
  const file = await ctx.prisma.sourceFile.create({
    data: { originalName: `${kind.toLowerCase()}.pdf`, mime: 'application/pdf', size: buf.length, sha256: `p3${Date.now()}${Math.random()}`, storageKey: key, pageCount: 1, entityId, districtId: purchaseDistrictId, siteId: purchaseSiteId, uploadedById: staff.id, status: 'DONE', kind, forBillId },
  });
  const data = { header: { vendorName, vendorAddress: '1 Market Road', vendorGstin: '33ABCDE1234F1Z5', billNo: `L${Math.floor(Math.random() * 1e6)}`, billDate: '2026-12-01' }, lines: LINES, charges: [], printed: { grandTotal: total }, pages: [1], supplyType: 'INTRA', overrides: {} };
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
      districtId: purchaseDistrictId,
      siteId: purchaseSiteId,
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
  it('combines created, uploaded, unchecked and processing quotations in one comparison', async () => {
    const purchase = await itemsList();
    const first = await ctx.http().post(`/purchases/${purchase.id}/estimate`).set(auth(staff.token)).send({});
    expect(first.status).toBe(201);
    expect((await ctx.http().get(`/purchases/${purchase.id}/quotations`).set(auth(staff.token))).body.comparisonAvailable).toBe(false);

    await itemsList('QUOTATION', purchase.id, 'Uploaded Shop', 90000);
    expect((await ctx.http().get(`/purchases/${purchase.id}/quotations`).set(auth(staff.token))).body.comparisonAvailable).toBe(true);
    const unchecked = await itemsList('QUOTATION', purchase.id, 'Unchecked Shop', 95000);
    await ctx.prisma.bill.update({ where: { id: unchecked.id }, data: { status: 'NEEDS_REVIEW', grandTotal: null } });
    await ctx.prisma.sourceFile.update({ where: { id: unchecked.fileId }, data: { status: 'EXTRACTING' } });
    const generated = await itemsList('QUOTATION', purchase.id, 'Generated Shop', 100000);
    await ctx.prisma.bill.update({ where: { id: generated.id }, data: { fileId: purchase.fileId } });
    await ctx.prisma.sourceFile.create({ data: { originalName: 'Processing quotation.pdf', mime: 'application/pdf', size: 1, sha256: `pending${Date.now()}${Math.random()}`, storageKey: 'test/pending.pdf', entityId, districtId: tv.id, siteId, kind: 'QUOTATION', forBillId: purchase.id, uploadedById: staff.id, status: 'EXTRACTING' } });
    await ctx.prisma.sourceFile.create({ data: { originalName: 'Failed quotation.pdf', mime: 'application/pdf', size: 1, sha256: `failed${Date.now()}${Math.random()}`, storageKey: 'test/failed.pdf', entityId, districtId: tv.id, siteId, kind: 'QUOTATION', forBillId: purchase.id, uploadedById: staff.id, status: 'FAILED' } });
    const second = await ctx.http().post(`/purchases/${purchase.id}/estimate`).set(auth(staff.token)).send({});
    expect(second.status).toBe(201);
    const firstDetails = await ctx.http().get(`/estimates/${first.body.id}`).set(auth(staff.token));
    await ctx.prisma.quotation.create({ data: { issuerEntityId: entityId, toEntityId: entityId, districtId: tv.id, siteId, billId: purchase.id, content: firstDetails.body.content, grandTotal: 80000, createdById: staff.id } });

    const comparison = await buildComparison(ctx.prisma as any, ctx.app.get(DocumentsService), purchase.id);
    expect(comparison).not.toBeNull();
    expect(comparison!.rows).toHaveLength(9);
    expect(comparison!.rows).toContainEqual(expect.objectContaining({ party: 'Uploaded Shop', amount: 90000 }));
    expect(comparison!.rows).toContainEqual(expect.objectContaining({ party: 'Unchecked Shop', amount: null, statusLabel: 'NEEDS REVIEW' }));
    expect(comparison!.rows).toContainEqual(expect.objectContaining({ party: 'Processing quotation.pdf', amount: null, statusLabel: 'PROCESSING' }));
    expect(comparison!.rows).toContainEqual(expect.objectContaining({ party: 'Failed quotation.pdf', amount: null, statusLabel: 'READ FAILED' }));
    expect(comparison!.rows).toContainEqual(expect.objectContaining({ party: 'quotation.pdf', amount: null, statusLabel: 'NO EXTRACTED DATA' }));
    expect(comparison!.html.match(/<table class="comparison">/g)).toHaveLength(3);
    expect(comparison!.html).not.toMatch(/\bdraft\b/i);
    expect(comparison!.html).toContain('&mdash;');
    expect(comparison!.html).not.toContain('Recommended to place');
    const pdf = await ctx.http().get(`/purchases/${purchase.id}/comparison.pdf`).set(auth(staff.token)).buffer(true).parse(binary);
    expect(pdf.status).toBe(200);
    expect((await PDFDocument.load(pdf.body)).getPageCount()).toBeGreaterThan(0);
  });

  it('creates a draft with the bill shop and a shop/date reference', async () => {
    expect((await ctx.http().post(`/orders/${orderId}/estimate`).set(auth(viewer.token))).status).toBe(403);
    const e = await ctx.http().post(`/orders/${orderId}/estimate`).set(auth(staff.token)).send({});
    expect(e.status).toBe(201);
    expect(e.body.number).toMatch(/^(QT-\d{8}-\d{4}|QT-\d{3}|\d{2}\/Q)$/);
    const g = await ctx.http().get(`/estimates/${e.body.id}`).set(auth(staff.token));
    expect(g.body.content.lines).toHaveLength(2);
    expect(g.body.content.to).toEqual(g.body.defaultRecipient);
    expect(g.body.content.sourceShop).toMatchObject({ name: 'Sri Murugan Hardwares', address: '1 Market Road' });
    expect(g.body.shops).toContainEqual(expect.objectContaining({ name: 'Sri Murugan Hardwares', address: '1 Market Road' }));
    // editable, but its date is not
    const content = { ...g.body.content, notes: 'Rates as per items list', lines: [{ ...g.body.content.lines[0], rate: 390 }, g.body.content.lines[1]] };
    const u = await ctx.http().put(`/estimates/${e.body.id}`).set(auth(staff.token)).send({ content, createdAt: '2020-01-01' });
    expect(u.status).toBe(200);
    const after = await ctx.prisma.estimate.findUniqueOrThrow({ where: { id: e.body.id } });
    expect(after.createdAt.toISOString()).toBe(new Date(g.body.createdAt).toISOString());
    const html = await ctx.http().get(`/estimates/${e.body.id}/preview`).set(auth(staff.token));
    expect(html.text).toMatch(/QUOTATION/);
    expect(html.text.replace(/<[^>]+>/g, ' ')).not.toMatch(/\bdraft\b/i);
    expect(html.text).toContain('Quotation no.');
    expect(html.text).toContain('<h1>Sri Murugan Hardwares</h1>');
    expect(html.text).not.toMatch(/INTERNAL ESTIMATE|ESTIMATE|NOT A VENDOR QUOTATION/);
    expect(html.text).toMatch(/Rates as per items list/);
  });

  it('prints the header typed on it, with no logo; an admin can keep it for new estimates', async () => {
    const e = await ctx.http().post(`/orders/${orderId}/estimate`).set(auth(staff.token)).send({ marginPct: 3 });
    const g = await ctx.http().get(`/estimates/${e.body.id}`).set(auth(staff.token));
    expect(g.body.defaultHeader.orgName).toBeTruthy();
    const header = { orgName: 'Test Header Org', trustLine: 'Run by the test', address: '1 Test Road\nArani 632301', phones: '04173 222333', email: 'est@example.org', gstin: '33AAAAA0000A1Z5' };
    g.body.content.sourceShop = null;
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
    await ctx.http().put(`/estimates/${e2.body.id}`).set(auth(staff.token)).send({ content: { ...g2.body.content, sourceShop: null } });
    expect((await ctx.http().get(`/estimates/${e2.body.id}/preview`).set(auth(staff.token))).text).toMatch(/Test Header Org/);
  });

  it('uses the bill shop and keeps header defaults and shop choices scoped to each site', async () => {
    const otherSite = await ctx.prisma.site.create({ data: { name: `Other Site ${Date.now()}`, districtId: tv.id, billingName: 'Amrita Vidyalayam, Arani', billingAddress: 'Amrita Vidyalayam\nArani Road, Arani\nTiruvannamalai 632301' } });
    const bill = await itemsList('BILL', undefined, 'Other Site Shop', 82220, otherSite.id);
    const created = await ctx.http().post(`/purchases/${bill.id}/estimate`).set(auth(staff.token)).send({});
    expect(created.status).toBe(201);
    expect(created.body.number).toMatch(/^(QT-\d{8}-\d{4}|QT-\d{3}|\d{2}\/Q)$/);
    const quotation = await ctx.http().get(`/estimates/${created.body.id}`).set(auth(staff.token));
    expect(quotation.body.defaultHeader).toMatchObject({ orgName: 'Amrita Vidyalayam, Arani', address: 'Amrita Vidyalayam\nArani Road, Arani\nTiruvannamalai 632301' });
    expect(quotation.body.content.to).toEqual({ name: 'Amrita Vidyalayam, Arani', address: 'Managed by Mata Amritanandamayi Math\nAmrita Vidyalayam\nArani Road, Arani\nTiruvannamalai 632301' });
    expect(quotation.body.defaultRecipient).toEqual(quotation.body.content.to);
    expect(quotation.body.content.draftLayout).toBeGreaterThanOrEqual(0);
    expect(quotation.body.content.draftLayout).toBeLessThan(10);
    expect(quotation.body.content.sourceShop).toMatchObject({ name: 'Other Site Shop', address: '1 Market Road' });
    expect(quotation.body.content.lines.map((line: any) => line.rate)).toEqual(LINES.map((line) => line.rate));
    expect(quotation.body.shops).toEqual([{ name: 'Other Site Shop', address: '1 Market Road' }]);
    const edited = { ...quotation.body.content, estimateDate: '2025-01-03', sourceShop: { ...quotation.body.content.sourceShop, address: '3 New Road' } };
    expect((await ctx.http().put(`/estimates/${created.body.id}`).set(auth(staff.token)).send({ content: edited })).status).toBe(200);
    const saved = await ctx.http().get(`/estimates/${created.body.id}`).set(auth(staff.token));
    expect(saved.body.content.to).toMatchObject(quotation.body.content.to);
    expect(saved.body.content.sourceShop.address).toBe('3 New Road');
    expect(saved.body.content.draftLayout).toBe(0);
    expect(saved.body.number).toBe(created.body.number);
    const preview = (await ctx.http().get(`/estimates/${created.body.id}/preview`).set(auth(staff.token))).text;
    expect(preview).toContain('Managed by Mata Amritanandamayi Math<br>Amrita Vidyalayam<br>Arani Road, Arani<br>Tiruvannamalai 632301');
    expect(preview).toContain('03-01-2025');
    expect(preview).toContain('data-draft-layout="0"');

    const masterShop = await ctx.prisma.vendor.create({ data: { name: 'Second Site Shop', address: '2 Master Road' } });
    expect((await ctx.http().post(`/sites/${otherSite.id}/shops`).set(auth(viewer.token)).send({ vendorId: masterShop.id })).status).toBe(403);
    expect((await ctx.http().post(`/sites/${otherSite.id}/shops`).set(auth(staff.token)).send({ vendorId: masterShop.id })).status).toBe(201);
    expect((await ctx.http().get(`/sites/${otherSite.id}/shops`).set(auth(staff.token))).body).toEqual([{ id: masterShop.id, name: 'Second Site Shop', address: '2 Master Road', gstin: null }]);
    const choices = await ctx.http().get(`/estimates/${created.body.id}`).set(auth(staff.token));
    expect(choices.body.shops).toEqual(expect.arrayContaining([{ name: 'Other Site Shop', address: '1 Market Road' }, { name: 'Second Site Shop', address: '2 Master Road' }]));
    const later = await ctx.http().post(`/purchases/${bill.id}/estimate`).set(auth(staff.token)).send({ sourceShopName: 'Second Site Shop' });
    expect(later.status).toBe(201);
    expect(later.body.number).toMatch(/^Second Site Shop\/QT\d{4,}\/20261126$/);
    const laterQuotation = await ctx.http().get(`/estimates/${later.body.id}`).set(auth(staff.token));
    expect(laterQuotation.body.content.draftLayout).toBe(1);
    expect(laterQuotation.body.content.sourceShop).toEqual({ name: 'Second Site Shop', address: '2 Master Road' });
    expect(laterQuotation.body.content.to).toEqual(quotation.body.content.to);
    expect(laterQuotation.body.content.lines.map((line: any) => line.rate)).toEqual(LINES.map((line) => line.rate));
    expect((await ctx.http().get(`/estimates/${later.body.id}/preview`).set(auth(staff.token))).text).toContain('data-draft-layout="1"');
    for (const id of [created.body.id, later.body.id]) {
      const pdf = await ctx.http().get(`/estimates/${id}/pdf`).set(auth(staff.token)).buffer(true).parse(binary);
      expect(pdf.status).toBe(200);
      expect((await PDFDocument.load(pdf.body)).getPageCount()).toBeGreaterThan(0);
    }
    const wrongSite = await ctx.http().post(`/purchases/${bill.id}/estimate`).set(auth(staff.token)).send({ sourceShopName: 'Sri Murugan Hardwares' });
    expect(wrongSite.status).toBe(400);

    const samePurchase = await Promise.all([0, 1].map(() => ctx.http().post(`/purchases/${bill.id}/estimate`).set(auth(staff.token)).send({ sourceShopName: 'Second Site Shop' })));
    expect(samePurchase.map((response) => response.status)).toEqual([201, 201]);
    const samePurchaseDrafts = await Promise.all(samePurchase.map((response) => ctx.http().get(`/estimates/${response.body.id}`).set(auth(staff.token))));
    expect(samePurchaseDrafts.map((response) => response.body.content.draftLayout).sort()).toEqual([2, 3]);
    const formats = [
      /^Other Site Shop\/20261126\/QT\d+$/, /^Second Site Shop\/QT\d+\/20261126$/,
      /^20261126\/Second Site Shop\/QT\d+$/, /^20261126\/QT\d+\/Second Site Shop$/,
      /^QT\d+\/Second Site Shop\/20261126$/, /^QT\d+\/20261126\/Second Site Shop$/,
      /^Second Site Shop-20261126\/QT\d+$/, /^Second Site Shop\/20261126-QT\d+$/,
      /^20261126-Second Site Shop\/QT\d+$/, /^QT\d+\/20261126-Second Site Shop$/,
    ];
    expect(created.body.number).toMatch(formats[0]);
    expect(later.body.number).toMatch(formats[1]);
    samePurchase.forEach((response, index) => expect(response.body.number).toMatch(formats[samePurchaseDrafts[index].body.content.draftLayout]));
    const numbers = new Set([created.body.number, later.body.number, ...samePurchase.map((response) => response.body.number)]);
    for (let index = 4; index < 10; index++) {
      const extra = await ctx.http().post(`/purchases/${bill.id}/estimate`).set(auth(staff.token)).send({ sourceShopName: 'Second Site Shop' });
      expect(extra.status).toBe(201);
      expect(extra.body.number).toMatch(formats[index]);
      numbers.add(extra.body.number);
      const details = await ctx.http().get(`/estimates/${extra.body.id}`).set(auth(staff.token));
      expect(details.body.content.draftLayout).toBe(index);
      const html = (await ctx.http().get(`/estimates/${extra.body.id}/preview`).set(auth(staff.token))).text;
      expect(html).toContain(`data-draft-layout="${index}"`);
      expect(html.replace(/<[^>]+>/g, ' ')).not.toMatch(/\bdraft\b/i);
    }
    expect(numbers.size).toBe(10);
    expect((await ctx.http().delete(`/sites/${otherSite.id}/shops/${masterShop.id}`).set(auth(staff.token))).status).toBe(200);
    expect((await ctx.http().get(`/sites/${otherSite.id}/shops`).set(auth(staff.token))).body).toEqual([]);
    expect(await ctx.prisma.vendor.findUnique({ where: { id: masterShop.id } })).not.toBeNull();

    const otherDistrict = await ctx.prisma.district.findFirstOrThrow({ where: { entityId, id: { not: tv.id } } });
    const thirdSite = await ctx.prisma.site.create({ data: { name: `Third Site ${Date.now()}`, districtId: otherDistrict.id } });
    const firstBill = await itemsList('BILL', undefined, 'Common Shop', 82220, otherSite.id);
    const secondBill = await itemsList('BILL', undefined, 'Common Shop', 82220, thirdSite.id, otherDistrict.id);
    const concurrent = await Promise.all([firstBill, secondBill].map((item) => ctx.http().post(`/purchases/${item.id}/estimate`).set(auth(ctx.adminToken)).send({})));
    expect(concurrent.map((response) => response.status)).toEqual([201, 201]);
    expect(concurrent[0].body.number).toMatch(/^Common Shop\/20261126\/QT\d{4,}$/);
    expect(concurrent[1].body.number).toMatch(/^Common Shop\/20261126\/QT\d{4,}$/);
    expect(concurrent[0].body.number).not.toBe(concurrent[1].body.number);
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
  it('holds estimate, quotations, comparison, PO, bill and workbook back to back, with no scanned pages', async () => {
    const r = await ctx.http().get(`/orders/${orderId}/purchase-file.pdf`).set(auth(viewer.token)).buffer(true).parse(binary);
    expect(r.status).toBe(200);
    expect(r.body.subarray(0, 4).toString()).toBe('%PDF');
    const doc = await PDFDocument.load(r.body);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(3);
    const job = await ctx.prisma.exportJob.findFirstOrThrow({ where: { kind: 'PURCHASE_FILE', params: { path: ['orderId'], equals: orderId } }, orderBy: { createdAt: 'desc' } });
    const titles = (job.params as any).sections.map((s: any) => s.title);
    // one section per estimate (the header test made two more)
    expect(titles).toEqual([
      'Quotation',
      'Quotation',
      'Quotation',
      'Store quotation 1',
      'Store quotation 2',
      'Quotation requests sent',
      'Comparison statement',
      'Purchase indent',
      'Purchase Order',
      'Bill',
      'Workbook entries',
    ]);
  });

  it('a purchase with no quotation gets the "No store quotation" page', async () => {
    const b = await itemsList();
    await ctx.http().put(`/purchases/${b.id}/no-quotation`).set(auth(staff.token)).send({ reason: 'Emergency purchase at site; only one shop nearby' });
    const o = await ctx.http().post('/orders/from-bill').set(auth(staff.token)).send({ billId: b.id });
    const r = await ctx.http().get(`/orders/${o.body.id}/purchase-file.pdf`).set(auth(staff.token)).buffer(true).parse(binary);
    expect(r.status).toBe(200);
    const job = await ctx.prisma.exportJob.findFirstOrThrow({ where: { kind: 'PURCHASE_FILE', params: { path: ['orderId'], equals: o.body.id } } });
    expect((job.params as any).sections.map((s: any) => s.title)).toEqual(['No store quotation', 'Purchase indent', 'Purchase Order', 'Bill', 'Workbook entries']);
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
    expect(e.body.number).toMatch(/^(QT-\d{8}-\d{4}|QT-\d{3}|\d{2}\/Q)$/);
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

    // the purchase file, also from the purchase page
    const fp = await ctx.http().get(`/purchases/${b.id}/reports.pdf`).set(auth(viewer.token)).buffer(true).parse(binary);
    expect(fp.status).toBe(200);
    expect((await PDFDocument.load(fp.body)).getPageCount()).toBeGreaterThanOrEqual(2);
    expect((await ctx.http().get(`/purchases/${b.id}/purchase-file.pdf`).set(auth(viewer.token))).status).toBe(200);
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
