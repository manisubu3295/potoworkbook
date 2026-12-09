import { auth, Ctx, makeUser, setupApp } from './helpers';

/**
 * Phase 4: reports (JSON, Excel, PDF), global search, audit log view, push subscriptions.
 * Uses district TK so numbers and totals do not mix with other phases.
 */
let ctx: Ctx;
let entityId: string;
let tk: { id: string };
let siteId: string;
let siteName: string;
let staff: { id: string; token: string };
let staff2: { id: string; token: string };
let viewer: { id: string; token: string };
let approved: { id: string; number: string };
let pendingId: string;
let cancelled: { id: string; number: string };

const binary = (res: any, cb: any) => {
  const chunks: Buffer[] = [];
  res.on('data', (d: Buffer) => chunks.push(d));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
};

async function order(by: { id: string; token: string }, vendorName: string, lines: any[]) {
  const file = await ctx.prisma.sourceFile.create({
    data: { originalName: 'b.pdf', mime: 'application/pdf', size: 1, sha256: `p4${Date.now()}${Math.random()}`, storageKey: 'none', entityId, districtId: tk.id, siteId, uploadedById: by.id, status: 'DONE' },
  });
  const data = { header: { vendorName, vendorGstin: '33AAACS1234K1Z5', billNo: `P4-${Math.floor(Math.random() * 1e6)}`, billDate: '2026-12-02' }, lines, charges: [], printed: {}, pages: [1], supplyType: 'INTRA', overrides: {} };
  const b = await ctx.prisma.bill.create({
    data: { fileId: file.id, status: 'REVIEWED', path: 'RULES', extraction: data as any, data: data as any, entityId, districtId: tk.id, siteId, vendorName, vendorGstin: data.header.vendorGstin, billNo: data.header.billNo, billDate: new Date(data.header.billDate), grandTotal: 0, orderType: 'PO', createdById: by.id, noQuotationReason: 'Only shop near the site' },
  });
  const o = await ctx.http().post('/orders/from-bill').set(auth(by.token)).send({ billId: b.id });
  expect(o.status).toBe(201);
  return o.body.id as string;
}

beforeAll(async () => {
  ctx = await setupApp();
  entityId = (await ctx.prisma.entity.findFirstOrThrow({ where: { shortCode: 'AV' } })).id;
  tk = await ctx.prisma.district.findFirstOrThrow({ where: { code: 'TK', entityId } });
  siteName = `Thoothukudi Hospital ${Date.now()}`;
  siteId = (await ctx.http().post('/sites').set(auth(ctx.adminToken)).send({ name: siteName, districtId: tk.id })).body.id;
  staff = await makeUser(ctx, 'STAFF', ['TK']);
  staff2 = await makeUser(ctx, 'STAFF', ['TK']);
  viewer = await makeUser(ctx, 'VIEWER', ['TK']);

  // one approved, one waiting, one cancelled
  const a = await order(staff, 'Kannan Paints', [
    { description: 'Emulsion paint white 20 L', unit: 'NOS', qty: 10, rate: 4000, gstRate: 18, amount: 40000 },
    { description: 'Wall putty 40 kg', unit: 'NOS', qty: 20, rate: 900, gstRate: 28, amount: 18000 },
  ]);
  await ctx.http().post(`/orders/${a}/submit`).set(auth(staff.token));
  const ap = await ctx.http().post(`/orders/${a}/approve`).set(auth(ctx.adminToken));
  approved = { id: a, number: ap.body.number };

  pendingId = await order(staff2, 'Velan Electricals', [{ description: 'Copper wire 2.5 sq mm', unit: 'MTR', qty: 300, rate: 30, gstRate: 18, amount: 9000 }]);
  await ctx.http().post(`/orders/${pendingId}/submit`).set(auth(staff2.token));

  const c = await order(staff, 'Kannan Paints', [{ description: 'Primer', unit: 'NOS', qty: 5, rate: 1000, gstRate: 18, amount: 5000 }]);
  await ctx.http().post(`/orders/${c}/submit`).set(auth(staff.token));
  const cp = await ctx.http().post(`/orders/${c}/approve`).set(auth(ctx.adminToken));
  await ctx.http().post(`/orders/${c}/cancel`).set(auth(ctx.adminToken)).send({ reason: 'Ordered twice by mistake' });
  cancelled = { id: c, number: cp.body.number };
});
afterAll(async () => {
  await ctx.app.close();
});

describe('reports', () => {
  it('lists the seven reports', async () => {
    const r = await ctx.http().get('/reports').set(auth(viewer.token));
    expect(r.body.map((x: any) => x.kind)).toEqual(['po-register', 'vendor-spend', 'site-spend', 'gst-summary', 'pending-approvals', 'cancelled', 'extraction']);
  });

  it('PO register lists approved and cancelled numbers; cancelled are not in the total', async () => {
    const r = await ctx.http().get(`/reports/po-register?siteId=${siteId}`).set(auth(viewer.token));
    expect(r.status).toBe(200);
    const rows = r.body.tables[0].rows;
    expect(rows.map((x: any) => x.number).sort()).toEqual([approved.number, cancelled.number].sort());
    expect(rows.find((x: any) => x.number === cancelled.number).status).toBe('Cancelled');
    expect(r.body.tables[0].total.total).toBeCloseTo(40000 * 1.18 + 18000 * 1.28, 0);
  });

  it('vendor, site and GST reports add up approved orders only', async () => {
    const v = await ctx.http().get(`/reports/vendor-spend?siteId=${siteId}`).set(auth(viewer.token));
    expect(v.body.tables[0].rows).toHaveLength(1);
    expect(v.body.tables[0].rows[0]).toMatchObject({ key: 'Kannan Paints', orders: 1, taxable: 58000 });
    const s = await ctx.http().get(`/reports/site-spend?siteId=${siteId}`).set(auth(viewer.token));
    expect(s.body.tables[0].rows[0]).toMatchObject({ key: siteName, orders: 1 });
    const g = await ctx.http().get(`/reports/gst-summary?siteId=${siteId}`).set(auth(viewer.token));
    const rates = g.body.tables[0].rows;
    expect(rates.map((x: any) => x.rate)).toEqual([18, 28]);
    expect(rates[0]).toMatchObject({ taxable: 40000, cgst: 3600, sgst: 3600, igst: 0, tax: 7200 });
    expect(rates[1]).toMatchObject({ taxable: 18000, cgst: 2520, sgst: 2520 });
    expect(g.body.tables[0].total.tax).toBeCloseTo(12240, 2);
  });

  it('pending approvals and cancelled orders', async () => {
    const p = await ctx.http().get(`/reports/pending-approvals?siteId=${siteId}`).set(auth(viewer.token));
    expect(p.body.tables[0].rows.map((x: any) => x.id)).toEqual([pendingId]);
    expect(p.body.tables[0].rows[0].days).toBe(0);
    const c = await ctx.http().get(`/reports/cancelled?siteId=${siteId}`).set(auth(viewer.token));
    expect(c.body.tables[0].rows[0]).toMatchObject({ number: cancelled.number, reason: 'Ordered twice by mistake' });
  });

  it('staff see only their own orders', async () => {
    const r = await ctx.http().get(`/reports/pending-approvals?siteId=${siteId}`).set(auth(staff.token));
    expect(r.body.tables[0].rows).toHaveLength(0);
    const r2 = await ctx.http().get(`/reports/pending-approvals?siteId=${siteId}`).set(auth(staff2.token));
    expect(r2.body.tables[0].rows).toHaveLength(1);
  });

  it('the bill-reading report counts bills by path', async () => {
    const r = await ctx.http().get(`/reports/extraction?siteId=${siteId}`).set(auth(viewer.token));
    const rules = r.body.tables[0].rows.find((x: any) => x.path.startsWith('Typed'));
    expect(rules.bills).toBe(3);
    expect(r.body.tables[0].total.bills).toBe(3);
  });

  it('exports Excel and PDF, and refuses unknown reports and other districts', async () => {
    const x = await ctx.http().get(`/reports/gst-summary?siteId=${siteId}&format=xlsx`).set(auth(viewer.token)).buffer(true).parse(binary);
    expect(x.body.subarray(0, 2).toString()).toBe('PK');
    const p = await ctx.http().get(`/reports/po-register?siteId=${siteId}&format=pdf`).set(auth(viewer.token)).buffer(true).parse(binary);
    expect(p.body.subarray(0, 4).toString()).toBe('%PDF');
    expect((await ctx.http().get('/reports/nope').set(auth(viewer.token))).status).toBe(404);
    const kk = await ctx.prisma.district.findFirstOrThrow({ where: { code: 'KK', entityId } });
    expect((await ctx.http().get(`/reports/po-register?districtId=${kk.id}`).set(auth(viewer.token))).status).toBe(403);
  });
});

describe('search', () => {
  it('finds orders by number, store, site and item text; bills by GSTIN; workbook items', async () => {
    const byNo = await ctx.http().get(`/search?q=${encodeURIComponent(approved.number)}`).set(auth(viewer.token));
    expect(byNo.body.orders.map((o: any) => o.id)).toContain(approved.id);
    const byVendor = await ctx.http().get('/search?q=velan').set(auth(viewer.token));
    expect(byVendor.body.orders.map((o: any) => o.id)).toContain(pendingId);
    expect(byVendor.body.bills.length).toBeGreaterThan(0);
    const bySite = await ctx.http().get(`/search?q=${encodeURIComponent(siteName)}`).set(auth(viewer.token));
    expect(bySite.body.sites.map((s: any) => s.id)).toEqual([siteId]);
    expect(bySite.body.orders.length).toBe(3);
    const byItem = await ctx.http().get('/search?q=putty').set(auth(viewer.token));
    expect(byItem.body.orders.find((o: any) => o.id === approved.id).matchedLine).toBe('Wall putty 40 kg');
    expect(byItem.body.items.map((i: any) => i.item)).toContain('Wall putty 40 kg');
    const byGstin = await ctx.http().get('/search?q=33aaacs1234k').set(auth(viewer.token));
    expect(byGstin.body.bills.length).toBeGreaterThanOrEqual(3);
  });

  it('filters by amount range and stays inside the districts of the user', async () => {
    const r = await ctx.http().get('/search?q=kannan&min=60000').set(auth(viewer.token));
    expect(r.body.orders.map((o: any) => o.id)).toEqual([approved.id]);
    const other = await makeUser(ctx, 'VIEWER', ['KK']);
    const o = await ctx.http().get('/search?q=kannan').set(auth(other.token));
    expect(o.body.orders).toHaveLength(0);
    expect(o.body.bills).toHaveLength(0);
    // wildcards are taken literally
    const w = await ctx.http().get('/search?q=%25').set(auth(viewer.token));
    expect(w.status).toBe(200);
  });
});

describe('audit log', () => {
  it('admins and viewers see all entries, filtered; staff only their own', async () => {
    const a = await ctx.http().get(`/audit?entityType=Order&entityId=${approved.id}`).set(auth(viewer.token));
    expect(a.status).toBe(200);
    expect(a.body.rows.map((r: any) => r.action)).toEqual(expect.arrayContaining(['SUBMIT', 'APPROVE']));
    const mine = await ctx.http().get(`/audit?entityType=Order&entityId=${approved.id}`).set(auth(staff2.token));
    expect(mine.body.rows).toHaveLength(0);
    const own = await ctx.http().get('/audit').set(auth(staff2.token));
    expect(own.body.rows.every((r: any) => r.userEmail === own.body.rows[0].userEmail)).toBe(true);
    const x = await ctx.http().get('/audit/export.xlsx?action=APPROVE').set(auth(ctx.adminToken)).buffer(true).parse(binary);
    expect(x.body.subarray(0, 2).toString()).toBe('PK');
  });

  it('cannot be changed at database level', async () => {
    const row = await ctx.prisma.auditLog.findFirstOrThrow({ where: { entityId: approved.id } });
    await expect(ctx.prisma.auditLog.update({ where: { id: row.id }, data: { action: 'X' } })).rejects.toThrow();
    await expect(ctx.prisma.auditLog.delete({ where: { id: row.id } })).rejects.toThrow();
  });
});

describe('push notifications', () => {
  it('stores a subscription per device and removes it', async () => {
    const k = await ctx.http().get('/notifications/push-key').set(auth(staff.token));
    expect(k.status).toBe(200);
    const sub = { endpoint: `https://push.example.org/${Date.now()}`, keys: { p256dh: 'BPk', auth: 'aa' } };
    expect((await ctx.http().post('/notifications/push/subscribe').set(auth(staff.token)).send(sub)).body.ok).toBe(true);
    expect((await ctx.http().post('/notifications/push/subscribe').set(auth(staff.token)).send({ endpoint: 'http://insecure', keys: sub.keys })).body.ok).toBe(false);
    expect(await ctx.prisma.pushSubscription.count({ where: { endpoint: sub.endpoint, userId: staff.id } })).toBe(1);
    await ctx.http().post('/notifications/push/unsubscribe').set(auth(staff.token)).send({ endpoint: sub.endpoint });
    expect(await ctx.prisma.pushSubscription.count({ where: { endpoint: sub.endpoint } })).toBe(0);
  });
});
