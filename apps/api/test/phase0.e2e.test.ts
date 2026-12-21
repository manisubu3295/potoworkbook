import { auth, Ctx, makeUser, setupApp } from './helpers';
import { NumberingService } from '../src/numbering/numbering.service';

let ctx: Ctx;
beforeAll(async () => {
  ctx = await setupApp();
});
afterAll(async () => {
  await ctx.app.close();
});

describe('auth', () => {
  it('rejects wrong password with a friendly message', async () => {
    const r = await ctx.http().post('/auth/login').send({ email: 'admin@test.local', password: 'nope' });
    expect(r.status).toBe(401);
    expect(r.body.message).toBe('Email or password is wrong.');
  });

  it('locks the account after repeated failures', async () => {
    const u = await makeUser(ctx, 'STAFF', ['KK']);
    for (let i = 0; i < 3; i++) await ctx.http().post('/auth/login').send({ email: u.email, password: 'wrong' });
    const r = await ctx.http().post('/auth/login').send({ email: u.email, password: 'Passw0rd123' });
    expect(r.status).toBe(401);
    expect(r.body.message).toMatch(/locked/);
  });

  it('requires a session', async () => {
    expect((await ctx.http().get('/auth/me')).status).toBe(401);
  });

  it('returns me with districts and stores prefs', async () => {
    const me = await ctx.http().get('/auth/me').set(auth(ctx.adminToken));
    expect(me.body.role).toBe('SUPER_ADMIN');
    expect(me.body.districts).toHaveLength(38);
    const r = await ctx.http().patch('/auth/me').set(auth(ctx.adminToken)).send({ prefs: { lastDistrictId: 'x' }, language: 'ta' });
    expect(r.body.prefs.lastDistrictId).toBe('x');
    expect(r.body.language).toBe('ta');
  });
});

describe('roles and district scope', () => {
  it('Admins manage users and reset passwords, but never a Super Admin; Viewers cannot', async () => {
    const admin = await makeUser(ctx, 'ADMIN', ['KK']);
    const other = await makeUser(ctx, 'ADMIN', ['KK']);
    const viewer = await makeUser(ctx, 'VIEWER', ['KK']);
    expect((await ctx.http().get('/users').set(auth(admin.token))).status).toBe(200);
    expect((await ctx.http().get('/users').set(auth(viewer.token))).status).toBe(403);
    // reset another admin's password
    expect((await ctx.http().patch(`/users/${other.id}`).set(auth(admin.token)).send({ password: 'NewPassw0rd9' })).status).toBe(200);
    expect(await ctx.login(other.email, 'NewPassw0rd9')).toBeTruthy();
    // no Super Admin powers
    expect((await ctx.http().patch(`/users/${other.id}`).set(auth(admin.token)).send({ role: 'SUPER_ADMIN' })).status).toBe(403);
    const sa = await ctx.prisma.user.findFirstOrThrow({ where: { role: 'SUPER_ADMIN' } });
    expect((await ctx.http().patch(`/users/${sa.id}`).set(auth(admin.token)).send({ password: 'Hijack12345' })).status).toBe(403);
    // the Staff role is no longer handed out
    expect((await ctx.http().post('/users').set(auth(admin.token)).send({ email: `s${Date.now()}@test.local`, name: 'S', role: 'STAFF', password: 'Passw0rd123' })).status).toBe(400);
  });

  it('staff sees only assigned districts', async () => {
    const staff = await makeUser(ctx, 'STAFF', ['KK', 'MD']);
    const r = await ctx.http().get('/districts').set(auth(staff.token));
    expect(r.body.map((d: any) => d.code).sort()).toEqual(['KK', 'MD']);
  });

  it('staff cannot read numbering of another district', async () => {
    const staff = await makeUser(ctx, 'STAFF', ['KK']);
    const ch = await ctx.prisma.district.findFirstOrThrow({ where: { code: 'CH' } });
    expect((await ctx.http().get(`/districts/${ch.id}/numbering`).set(auth(staff.token))).status).toBe(403);
  });

  it('viewer cannot create vendors', async () => {
    const v = await makeUser(ctx, 'VIEWER', ['KK']);
    expect((await ctx.http().post('/vendors').set(auth(v.token)).send({ name: 'X' })).status).toBe(403);
  });
});

describe('masters', () => {
  it('pre-loads the 38 Tamil Nadu districts with codes', async () => {
    const r = await ctx.http().get('/districts').set(auth(ctx.adminToken));
    expect(r.body).toHaveLength(38);
    expect(r.body.find((d: any) => d.name === 'Kanyakumari').code).toBe('KK');
  });

  it('rejects a duplicate district code', async () => {
    const e = await ctx.prisma.entity.findFirstOrThrow();
    const r = await ctx.http().post('/districts').set(auth(ctx.adminToken)).send({ entityId: e.id, name: 'Dup', code: 'KK' });
    expect(r.status).toBe(409);
  });

  it('exports and re-imports districts as CSV (Tamil preserved)', async () => {
    const csv = await ctx.http().get('/districts/export.csv').set(auth(ctx.adminToken));
    expect(csv.text).toContain('கன்னியாகுமரி');
    const imported = await ctx.http().post('/districts/import').set(auth(ctx.adminToken)).send({ csv: csv.text });
    expect(imported.body).toEqual({ created: 0, updated: 38, errors: [] });
    const added = await ctx
      .http()
      .post('/districts/import')
      .set(auth(ctx.adminToken))
      .send({ csv: 'entity,name,code,stateCode\nAV,Puducherry,PY,34\n' });
    expect(added.body.created).toBe(1);
  });

  it('detects duplicate vendors by GSTIN', async () => {
    const body = { name: 'Siva Hardwares', gstin: '33AAAAA0000A1Z5' };
    expect((await ctx.http().post('/vendors').set(auth(ctx.adminToken)).send(body)).status).toBe(201);
    const dup = await ctx.http().post('/vendors').set(auth(ctx.adminToken)).send({ ...body, name: 'Siva Hardware' });
    expect(dup.status).toBe(409);
    expect(dup.body.message).toContain('Siva Hardwares');
  });
});

describe('numbering', () => {
  it('previews AVKK/{FY}/0001 for a fresh district', async () => {
    const kk = await ctx.prisma.district.findFirstOrThrow({ where: { code: 'KK' } });
    const r = await ctx.http().get(`/districts/${kk.id}/numbering`).set(auth(ctx.adminToken));
    expect(r.body.PO.preview).toMatch(/^AVKK\/\d\d-\d\d\/0001$/);
    expect(r.body.WO.preview).toMatch(/^AVKK\/WO\/\d\d-\d\d\/0001$/);
    expect(r.body.EST.preview).toMatch(/^AVKK\/EST\/\d\d-\d\d\/0001$/);
  });

  it('50 parallel allocations give 50 distinct consecutive numbers', async () => {
    const tn = await ctx.prisma.district.findFirstOrThrow({ where: { code: 'TN' } });
    const site = await ctx.prisma.site.create({ data: { name: `Parallel ${Date.now() % 100000}`, districtId: tn.id } });
    const svc = ctx.app.get(NumberingService);
    const date = new Date();
    const results = await Promise.all(
      Array.from({ length: 50 }, () =>
        ctx.prisma.$transaction((tx) => svc.allocate(tx, { entityId: tn.entityId, districtId: tn.id, siteId: site.id, docType: 'PO', date }), {
          maxWait: 60_000,
          timeout: 60_000,
        }),
      ),
    );
    const seqs = results.map((r) => r.seq).sort((a, b) => a - b);
    expect(new Set(results.map((r) => r.number)).size).toBe(50);
    expect(seqs).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
  });

  it('a {SITE} pattern numbers each site on its own: AV/KK/01, AV/KK/02, AV/NG/01', async () => {
    const tn = await ctx.prisma.district.findFirstOrThrow({ where: { code: 'TN' }, include: { entity: true } });
    const svc = ctx.app.get(NumberingService);
    const old = tn.entity.poPattern;
    await ctx.prisma.entity.update({ where: { id: tn.entityId }, data: { poPattern: '{ENTITY}/{SITE}/{SEQ}' } });
    try {
      const stamp = Date.now() % 100000;
      const a = await ctx.prisma.site.create({ data: { name: `Code A ${stamp}`, districtId: tn.id, code: null } });
      const b = await ctx.prisma.site.create({ data: { name: `Code B ${stamp}`, districtId: tn.id, code: 'NGX' } });
      const date = new Date();
      const run = (siteId: string) => ctx.prisma.$transaction((tx) => svc.allocate(tx, { entityId: tn.entityId, districtId: tn.id, siteId, docType: 'PO', date }));
      // no code yet: refused with a hint
      await expect(run(a.id)).rejects.toMatchObject({ message: expect.stringContaining('no site code') });
      await ctx.prisma.site.update({ where: { id: a.id }, data: { code: 'KKX' } });
      const pad = (n: number) => String(n).padStart(Math.max(1, tn.padWidth), '0');
      expect((await run(a.id)).number).toBe(`AV/KKX/${pad(1)}`);
      expect((await run(a.id)).number).toBe(`AV/KKX/${pad(2)}`);
      expect((await run(b.id)).number).toBe(`AV/NGX/${pad(1)}`);
      // site code must be free across the organisation
      const dup = await ctx.http().put(`/sites/${b.id}/setup`).set(auth(ctx.adminToken)).send({ code: 'kkx', address: 'Site road', billingAddress: 'Office road' });
      expect(dup.status).toBe(409);
      const bad = await ctx.http().put(`/sites/${b.id}/setup`).set(auth(ctx.adminToken)).send({ code: 'K1', address: 'Site road', billingAddress: 'Office road' });
      expect(bad.status).toBe(400);
    } finally {
      await ctx.prisma.entity.update({ where: { id: tn.entityId }, data: { poPattern: old } });
    }
  });

  it('PO numbers print the site code in place of the district code; no site code falls back to the district', async () => {
    const tn = await ctx.prisma.district.findFirstOrThrow({ where: { code: 'TN' }, include: { entity: true } });
    const svc = ctx.app.get(NumberingService);
    const stamp = Date.now() % 100000;
    const withCode = await ctx.prisma.site.create({ data: { name: `Own code ${stamp}`, districtId: tn.id, code: `Q${String.fromCharCode(65 + (stamp % 26))}${String.fromCharCode(65 + ((stamp >> 5) % 26))}` } });
    const noCode = await ctx.prisma.site.create({ data: { name: `No code ${stamp}`, districtId: tn.id, code: null } });
    const date = new Date();
    const run = (siteId: string) => ctx.prisma.$transaction((tx) => svc.allocate(tx, { entityId: tn.entityId, districtId: tn.id, siteId, docType: 'PO', date }));
    expect((await run(withCode.id)).number.startsWith(`${tn.entity.shortCode}${withCode.code}/`)).toBe(true);
    expect((await run(noCode.id)).number.startsWith(`${tn.entity.shortCode}TN/`)).toBe(true);
    const indent = await ctx.prisma.$transaction((tx) => svc.allocateIndent(tx, tn.entityId, tn.id, withCode.id, date));
    expect(indent.startsWith(`${tn.entity.shortCode}${withCode.code}/N/`)).toBe(true);
  });

  it('staff can add a site with its code; names stay unique in the district', async () => {
    const staff = await makeUser(ctx, 'STAFF', ['TN']);
    const tn = await ctx.prisma.district.findFirstOrThrow({ where: { code: 'TN' } });
    const name = `Chennai - Kovur ${Date.now() % 100000}`;
    const r = await ctx.http().post('/workspace/sites').set(auth(staff.token)).send({ name, districtId: tn.id, code: 'kvr' });
    expect(r.status).toBe(201);
    expect(r.body.code).toBe('KVR');
    const again = await ctx.http().post('/workspace/sites').set(auth(staff.token)).send({ name: name.toUpperCase(), districtId: tn.id });
    expect(again.status).toBe(409);
  });

  it('each site has its own PO, WO and indent counts; the next number is set in site settings', async () => {
    const tn = await ctx.prisma.district.findFirstOrThrow({ where: { code: 'TN' } });
    const svc = ctx.app.get(NumberingService);
    const stamp = Date.now() % 100000;
    const a = await ctx.prisma.site.create({ data: { name: `Own count A ${stamp}`, districtId: tn.id } });
    const b = await ctx.prisma.site.create({ data: { name: `Own count B ${stamp}`, districtId: tn.id } });
    const date = new Date();
    const run = (siteId: string) => ctx.prisma.$transaction((tx) => svc.allocate(tx, { entityId: tn.entityId, districtId: tn.id, siteId, docType: 'PO', date }));
    expect((await run(a.id)).seq).toBe(1);
    expect((await run(a.id)).seq).toBe(2);
    expect((await run(b.id)).seq).toBe(1);
    const low = await ctx.http().put(`/sites/${a.id}/numbering`).set(auth(ctx.adminToken)).send({ PO: 2, WO: 5 });
    expect(low.status).toBe(400);
    expect(low.body.message).toContain('higher than 2');
    const ok = await ctx.http().put(`/sites/${a.id}/numbering`).set(auth(ctx.adminToken)).send({ PO: 40, WO: 5, IND: 9 });
    expect(ok.status).toBe(200);
    expect([ok.body.PO.nextValue, ok.body.WO.nextValue, ok.body.IND.nextValue]).toEqual([40, 5, 9]);
    expect(ok.body.IND.preview).toMatch(/\/N\/09\/\d{4}-\d\d$/);
    expect((await run(a.id)).seq).toBe(40);
    const staff = await makeUser(ctx, 'STAFF', ['TN']);
    expect((await ctx.http().put(`/sites/${a.id}/numbering`).set(auth(staff.token)).send({ PO: 90 })).status).toBe(403);
  });

  it('a viewer cannot set the next number (Admins have every option)', async () => {
    const viewer = await makeUser(ctx, 'VIEWER', ['TN']);
    const tn = await ctx.prisma.district.findFirstOrThrow({ where: { code: 'TN' } });
    expect((await ctx.http().put(`/districts/${tn.id}/numbering/PO`).set(auth(viewer.token)).send({ nextValue: 500 })).status).toBe(403);
  });

  it('issued numbers cannot be deleted', async () => {
    await expect(ctx.prisma.issuedNumber.deleteMany({})).rejects.toThrow(/cannot be changed or deleted/);
  });
});

describe('audit log', () => {
  it('records logins and is append-only', async () => {
    const count = await ctx.prisma.auditLog.count({ where: { action: 'LOGIN' } });
    expect(count).toBeGreaterThan(0);
    await expect(ctx.prisma.auditLog.updateMany({ data: { action: 'X' } })).rejects.toThrow(/append-only/);
    await expect(ctx.prisma.auditLog.deleteMany({})).rejects.toThrow(/append-only/);
  });
});
