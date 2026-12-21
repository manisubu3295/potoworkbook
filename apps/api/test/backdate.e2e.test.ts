import { auth, Ctx, setupApp } from './helpers';

/**
 * Back-dated approval takes its place in date order (later numbers move up one), the number can be typed by
 * an Admin, drafts can be discarded (approved orders never).
 */
let ctx: Ctx;
let entityId: string;
let districtId: string;
let siteId: string;
let code: string;
let adminId: string;

const content = (vendor: string) => ({
  title: 'PURCHASE ORDER',
  vendor: { name: vendor },
  lines: [{ description: 'Cement', unit: 'BAG', qty: 10, rate: 400, gstRate: 18, amount: 4000 }],
  charges: [],
  terms: [],
});

async function pending(date: string, vendor: string) {
  return ctx.prisma.order.create({
    data: { type: 'PO', status: 'PENDING_APPROVAL', entityId, districtId, siteId, docDate: new Date(`${date}T12:00:00+05:30`), content: content(vendor) as any, createdById: adminId, grandTotal: 4720 },
  });
}
const approve = (id: string) => ctx.http().post(`/orders/${id}/approve`).set(auth(ctx.adminToken));
const numberOf = async (id: string) => (await ctx.prisma.order.findUniqueOrThrow({ where: { id } })).number;
const seqAt = async (id: string) => (await ctx.prisma.order.findUniqueOrThrow({ where: { id } })).numberSeq!;

beforeAll(async () => {
  ctx = await setupApp();
  const entity = await ctx.prisma.entity.findFirstOrThrow({ where: { shortCode: 'AV' } });
  entityId = entity.id;
  districtId = (await ctx.prisma.district.findFirstOrThrow({ where: { code: 'TM', entityId } })).id;
  adminId = (await ctx.prisma.user.findFirstOrThrow({ where: { email: 'admin@test.local' } })).id;
  const stamp = Date.now() % 100000;
  code = `B${String.fromCharCode(65 + (stamp % 26))}${String.fromCharCode(65 + ((stamp >> 5) % 26))}`;
  await ctx.prisma.site.updateMany({ where: { code }, data: { code: null } });
  siteId = (await ctx.prisma.site.create({ data: { name: `Backdate ${stamp}`, districtId, code } })).id;
});
afterAll(async () => ctx.app.close());

describe('back-dated numbering', () => {
  it('a back-dated PO takes the place of the first later one; later numbers move up', async () => {
    const may = await pending('2026-05-10', 'May shop');
    const jul = await pending('2026-07-10', 'July shop');
    const aug = await pending('2026-08-10', 'August shop');
    for (const o of [may, jul, aug]) expect((await approve(o.id)).status).toBe(201);
    const [n1, n2, n3] = [await numberOf(may.id), await numberOf(jul.id), await numberOf(aug.id)];
    expect(n1).toMatch(new RegExp(`^AV${code}/`));
    const [s1, s2, s3] = [await seqAt(may.id), await seqAt(jul.id), await seqAt(aug.id)];
    expect([s2 - s1, s3 - s1]).toEqual([1, 2]);

    // the workbook carries the numbers too
    const wbBefore = await ctx.prisma.workbookEntry.findFirstOrThrow({ where: { orderId: aug.id } });
    expect(wbBefore.poNumber).toBe(n3);

    const jun = await pending('2026-06-15', 'June shop');
    const r = await approve(jun.id);
    expect(r.status).toBe(201);
    expect(r.body.number).toBe(n2); // June takes July's number
    expect(r.body.renumbered).toHaveLength(2);
    expect(await numberOf(may.id)).toBe(n1);
    expect(await numberOf(jul.id)).toBe(n3); // July moved up to August's
    const augNow = await numberOf(aug.id);
    expect(await seqAt(aug.id)).toBe(s3 + 1);
    expect(await seqAt(jun.id)).toBe(s2);
    expect((await ctx.prisma.workbookEntry.findFirstOrThrow({ where: { orderId: aug.id } })).poNumber).toBe(augNow);
    const hist = await ctx.http().get(`/orders/${aug.id}/history`).set(auth(ctx.adminToken));
    expect(hist.body.some((h: any) => h.action === 'RENUMBER')).toBe(true);

    // an order dated today simply gets the next number
    const late = await pending('2026-09-01', 'September shop');
    expect((await approve(late.id)).status).toBe(201);
    expect(await seqAt(late.id)).toBe(s3 + 2);
  });

  it('a hand-typed number stays as typed when later numbers move', async () => {
    const a = await pending('2026-10-10', 'Oct shop');
    expect((await approve(a.id)).status).toBe(201);
    const typed = `PAPER-${Date.now() % 100000}`;
    expect((await ctx.http().put(`/orders/${a.id}/number`).set(auth(ctx.adminToken)).send({ number: typed })).status).toBe(200);
    expect((await ctx.prisma.workbookEntry.findFirstOrThrow({ where: { orderId: a.id } })).poNumber).toBe(typed);
    const before = await pending('2026-10-01', 'Early Oct shop');
    expect((await approve(before.id)).status).toBe(201);
    expect(await numberOf(a.id)).toBe(typed);
  });

  it('refuses a number another PO already has', async () => {
    const [x, y] = [await pending('2026-11-01', 'X'), await pending('2026-11-02', 'Y')];
    await approve(x.id);
    await approve(y.id);
    const r = await ctx.http().put(`/orders/${y.id}/number`).set(auth(ctx.adminToken)).send({ number: await numberOf(x.id) });
    expect(r.status).toBe(409);
  });
});

describe('site code change', () => {
  it("renumbers the site's orders and indents with the new code; hand-typed numbers stay", async () => {
    const stamp = Date.now() % 100000;
    const site = await ctx.prisma.site.create({ data: { name: `Recode ${stamp}`, districtId, code: null } });
    const mk = (date: string) =>
      ctx.prisma.order.create({ data: { type: 'PO', status: 'PENDING_APPROVAL', entityId, districtId, siteId: site.id, docDate: new Date(`${date}T12:00:00+05:30`), content: { ...content('Shop'), indentNo: `AVTM/N/0${date.slice(6, 7)}/2026-27` } as any, createdById: adminId, grandTotal: 4720 } });
    const [a, b] = [await mk('2026-05-01'), await mk('2026-06-01')];
    await approve(a.id);
    await approve(b.id);
    const oldA = await numberOf(a.id);
    expect(oldA).toMatch(/^AVTM\//); // no site code yet: district code
    await ctx.http().put(`/orders/${b.id}/number`).set(auth(ctx.adminToken)).send({ number: `HAND-${stamp}` });
    const newCode = `R${String.fromCharCode(65 + (stamp % 26))}${String.fromCharCode(65 + ((stamp >> 5) % 26))}`;
    await ctx.prisma.site.updateMany({ where: { code: newCode }, data: { code: null } });
    const r = await ctx.http().patch(`/sites/${site.id}`).set(auth(ctx.adminToken)).send({ code: newCode });
    expect(r.status).toBe(200);
    expect(await numberOf(a.id)).toBe(oldA!.replace('AVTM', `AV${newCode}`));
    expect(await numberOf(b.id)).toBe(`HAND-${stamp}`);
    expect((await ctx.prisma.workbookEntry.findFirstOrThrow({ where: { orderId: a.id } })).poNumber).toBe(await numberOf(a.id));
    const ind = ((await ctx.prisma.order.findUniqueOrThrow({ where: { id: a.id } })).content as any).indentNo;
    expect(ind.startsWith(`AV${newCode}/N/`)).toBe(true);
  });
});

describe('discard', () => {
  it('discards a draft but never an approved order', async () => {
    const d = await pending('2026-11-10', 'Draft shop');
    await ctx.prisma.order.update({ where: { id: d.id }, data: { status: 'DRAFT' } });
    expect((await ctx.http().delete(`/orders/${d.id}`).set(auth(ctx.adminToken))).status).toBe(200);
    expect(await ctx.prisma.order.findUnique({ where: { id: d.id } })).toBeNull();
    const a = await pending('2026-11-11', 'Approved shop');
    await approve(a.id);
    expect((await ctx.http().delete(`/orders/${a.id}`).set(auth(ctx.adminToken))).status).toBe(400);
  });

  it('lists sites with their completed orders for a year', async () => {
    const r = await ctx.http().get('/orders/by-site?fy=26-27').set(auth(ctx.adminToken));
    expect(r.status).toBe(200);
    const mine = r.body.find((s: any) => s.siteId === siteId);
    expect(mine.po).toBeGreaterThan(3);
    expect(mine.code).toBe(code);
  });
});
