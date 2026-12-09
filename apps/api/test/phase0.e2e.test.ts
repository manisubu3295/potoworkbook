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
  it('only Super Admin manages users', async () => {
    const admin = await makeUser(ctx, 'ADMIN', ['KK']);
    expect((await ctx.http().get('/users').set(auth(admin.token))).status).toBe(403);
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
    const svc = ctx.app.get(NumberingService);
    const date = new Date();
    const results = await Promise.all(
      Array.from({ length: 50 }, () =>
        ctx.prisma.$transaction((tx) => svc.allocate(tx, { entityId: tn.entityId, districtId: tn.id, docType: 'PO', date }), {
          maxWait: 60_000,
          timeout: 60_000,
        }),
      ),
    );
    const seqs = results.map((r) => r.seq).sort((a, b) => a - b);
    expect(new Set(results.map((r) => r.number)).size).toBe(50);
    expect(seqs).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
  });

  it('Super Admin can set the next number but not at or below the highest issued', async () => {
    const tn = await ctx.prisma.district.findFirstOrThrow({ where: { code: 'TN' } });
    const low = await ctx.http().put(`/districts/${tn.id}/numbering/PO`).set(auth(ctx.adminToken)).send({ nextValue: 50 });
    expect(low.status).toBe(400);
    expect(low.body.message).toContain('higher than 50');
    const ok = await ctx.http().put(`/districts/${tn.id}/numbering/PO`).set(auth(ctx.adminToken)).send({ nextValue: 120 });
    expect(ok.status).toBe(200);
    const r = await ctx.http().get(`/districts/${tn.id}/numbering`).set(auth(ctx.adminToken));
    expect(r.body.PO.preview).toMatch(/\/0120$/);
  });

  it('admin (not super admin) cannot set the next number', async () => {
    const admin = await makeUser(ctx, 'ADMIN', ['TN']);
    const tn = await ctx.prisma.district.findFirstOrThrow({ where: { code: 'TN' } });
    expect((await ctx.http().put(`/districts/${tn.id}/numbering/PO`).set(auth(admin.token)).send({ nextValue: 500 })).status).toBe(403);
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
