import { Body, Controller, Delete, Get, Header, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { DocType, Prisma, ResetPeriod } from '@prisma/client';
import { checkGstin, normalizeGstin, normalizeSiteCode, validatePattern } from '@pow/core';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../common/auth-user';
import { parseCsv, toCsv } from '../common/csv';
import { CurrentUser, Roles } from '../common/decorators';
import { fail } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { assertDistrict, districtWhere } from '../common/scope';
import { NumberingService } from '../numbering/numbering.service';

const pick = <T extends object>(obj: any, keys: (keyof T)[]): Partial<T> => {
  const out: any = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
};

const ENTITY_FIELDS = ['name', 'shortCode', 'address', 'gstin', 'logoKey', 'trustLine', 'signatory', 'stateCode', 'poPattern', 'woPattern', 'estPattern', 'qtPattern', 'separator', 'active'] as const;
const DISTRICT_FIELDS = ['name', 'nameTa', 'code', 'stateCode', 'active', 'resetPeriod', 'padWidth', 'headerAddress', 'headerPhone', 'headerEmail'] as const;
/** "" or null clears the code; otherwise 2-3 letters. */
const siteCodeOf = (v: unknown) => {
  if (v == null || String(v).trim() === '') return null;
  const c = normalizeSiteCode(v);
  if (!c) throw fail.bad('The site code must be 2 or 3 letters.', 'For example KK or MAD.');
  return c;
};
const SITE_FIELDS = ['name', 'code', 'districtId', 'address', 'contact', 'active'] as const;
const VENDOR_FIELDS = ['name', 'gstin', 'address', 'stateCode', 'phone', 'email', 'bankName', 'bankAccount', 'bankIfsc', 'active'] as const;
const ITEM_FIELDS = ['description', 'hsn', 'unit', 'gstRate', 'category'] as const;

function checkDistrictInput(d: any) {
  if (d.code !== undefined) {
    d.code = String(d.code).toUpperCase().trim();
    if (!/^[A-Z0-9]{1,6}$/.test(d.code)) throw fail.bad('District code must be 1 to 6 letters or digits.', 'Example: KK for Kanyakumari.');
  }
  if (d.padWidth !== undefined) {
    d.padWidth = Number(d.padWidth);
    if (!Number.isInteger(d.padWidth) || d.padWidth < 1 || d.padWidth > 8) throw fail.bad('Padding width must be between 1 and 8.');
  }
  if (d.resetPeriod !== undefined && !['NEVER', 'YEARLY', 'MONTHLY'].includes(d.resetPeriod)) throw fail.bad('Reset period must be Never, Yearly or Monthly.');
  if (d.name !== undefined && !String(d.name).trim()) throw fail.bad('District name is required.');
}

function cleanVendor(v: any) {
  if (v.gstin !== undefined) {
    v.gstin = v.gstin ? normalizeGstin(v.gstin) : null;
    if (v.gstin) {
      const g = checkGstin(v.gstin);
      if (!g.formatOk) throw fail.bad('GSTIN format looks wrong.', 'A GSTIN has 15 characters, like 33ABCDE1234F1Z5.');
      if (!v.stateCode) v.stateCode = g.stateCode;
    }
  }
  if (v.name !== undefined && !String(v.name).trim()) throw fail.bad('Vendor name is required.');
}

@ApiTags('masters')
@Controller()
export class MastersController {
  constructor(private prisma: PrismaService, private audit: AuditService, private numbering: NumberingService) {}

  // ---------- Entities ----------
  @Get('entities')
  entities() {
    return this.prisma.entity.findMany({ orderBy: { name: 'asc' } });
  }

  @Roles('SUPER_ADMIN', 'ADMIN')
  @Post('entities')
  async createEntity(@CurrentUser() u: AuthUser, @Body() body: any) {
    const data = pick<Prisma.EntityCreateInput>(body, ENTITY_FIELDS as any) as Prisma.EntityCreateInput;
    if (!data.name || !data.shortCode) throw fail.bad('Name and short code are required.');
    this.checkPatterns(data);
    const e = await this.prisma.entity.create({ data: { ...data, shortCode: String(data.shortCode).toUpperCase() } });
    await this.audit.log(u, 'CREATE', 'Entity', e.id, null, e);
    return e;
  }

  @Roles('SUPER_ADMIN', 'ADMIN')
  @Patch('entities/:id')
  async updateEntity(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: any) {
    const old = await this.prisma.entity.findUnique({ where: { id } });
    if (!old) throw fail.notFound('Entity');
    const data = pick<Prisma.EntityUpdateInput>(body, ENTITY_FIELDS as any);
    this.checkPatterns(data);
    const e = await this.prisma.entity.update({ where: { id }, data });
    await this.audit.log(u, 'UPDATE', 'Entity', id, old, e);
    return e;
  }

  private checkPatterns(d: any) {
    for (const k of ['poPattern', 'woPattern', 'estPattern', 'qtPattern']) {
      if (d[k] !== undefined) {
        const errors = validatePattern(d[k]);
        if (errors.length) throw fail.bad(`Number pattern is not valid: ${errors.join('; ')}`, 'Use tokens like {ENTITY}{DISTRICT}/{FY}/{SEQ}.');
      }
    }
  }

  // ---------- States ----------
  @Get('states')
  states() {
    return this.prisma.state.findMany({ orderBy: { name: 'asc' } });
  }

  @Roles('SUPER_ADMIN', 'ADMIN')
  @Post('states')
  async createState(@CurrentUser() u: AuthUser, @Body() body: { code: string; name: string }) {
    if (!/^\d{2}$/.test(body.code ?? '') || !body.name) throw fail.bad('State needs a 2-digit GST code and a name.', 'Example: 33 Tamil Nadu.');
    const s = await this.prisma.state.create({ data: { code: body.code, name: body.name } });
    await this.audit.log(u, 'CREATE', 'State', s.code, null, s);
    return s;
  }

  // ---------- Districts ----------
  @Get('districts')
  districts(@CurrentUser() u: AuthUser, @Query('all') all?: string, @Query('entityId') entityId?: string) {
    const where: Prisma.DistrictWhereInput = { ...(u.allDistricts ? {} : { id: { in: u.districtIds } }) };
    if (!all) where.active = true;
    if (entityId) where.entityId = entityId;
    return this.prisma.district.findMany({ where, orderBy: { name: 'asc' }, include: { state: true } });
  }

  @Roles('SUPER_ADMIN', 'ADMIN')
  @Post('districts')
  async createDistrict(@CurrentUser() u: AuthUser, @Body() body: any) {
    const data: any = pick(body, [...DISTRICT_FIELDS, 'entityId'] as any);
    checkDistrictInput(data);
    if (!data.entityId || !data.name || !data.code) throw fail.bad('Entity, name and code are required.');
    await this.assertCodeFree(data.entityId, data.code);
    const d = await this.prisma.district.create({ data });
    await this.audit.log(u, 'CREATE', 'District', d.id, null, d);
    return d;
  }

  @Roles('SUPER_ADMIN', 'ADMIN')
  @Patch('districts/:id')
  async updateDistrict(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: any) {
    const old = await this.prisma.district.findUnique({ where: { id } });
    if (!old) throw fail.notFound('District');
    const data: any = pick(body, DISTRICT_FIELDS as any);
    checkDistrictInput(data);
    if (data.code && data.code !== old.code) await this.assertCodeFree(old.entityId, data.code, id);
    const d = await this.prisma.district.update({ where: { id }, data });
    await this.audit.log(u, 'UPDATE', 'District', id, old, d);
    return d;
  }

  private async assertCodeFree(entityId: string, code: string, exceptId?: string) {
    const clash = await this.prisma.district.findFirst({ where: { entityId, code, NOT: exceptId ? { id: exceptId } : undefined } });
    if (clash) throw fail.conflict(`Code ${code} is already used by ${clash.name}.`, 'Pick a different code. Codes are unique per entity.');
  }

  @Roles('SUPER_ADMIN', 'ADMIN')
  @Get('districts/export.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="districts.csv"')
  async exportDistricts(@Query('entityId') entityId?: string) {
    const rows = await this.prisma.district.findMany({ where: entityId ? { entityId } : {}, include: { entity: true }, orderBy: { name: 'asc' } });
    return toCsv(
      ['entity', 'name', 'nameTa', 'code', 'stateCode', 'active', 'resetPeriod', 'padWidth', 'headerAddress', 'headerPhone', 'headerEmail'],
      rows.map((r) => ({ ...r, entity: r.entity.shortCode })),
    );
  }

  /** CSV import: upsert by (entity short code, district code). Body: { csv: string }. */
  @Roles('SUPER_ADMIN', 'ADMIN')
  @Post('districts/import')
  async importDistricts(@CurrentUser() u: AuthUser, @Body('csv') csv: string) {
    const rows = parseCsv(csv ?? '');
    if (!rows.length) throw fail.bad('The CSV file is empty.', 'Export the current list first and use it as a template.');
    const entities = await this.prisma.entity.findMany();
    const errors: string[] = [];
    let created = 0;
    let updated = 0;
    for (const [i, r] of rows.entries()) {
      try {
        const entity = entities.find((e) => e.shortCode === (r.entity || '').toUpperCase()) ?? (entities.length === 1 ? entities[0] : undefined);
        if (!entity) throw new Error(`unknown entity "${r.entity}"`);
        const data: any = {
          name: r.name,
          nameTa: r.nameTa || null,
          code: r.code,
          stateCode: r.stateCode || '33',
          active: r.active ? r.active.toLowerCase() !== 'false' : true,
          resetPeriod: (r.resetPeriod || 'YEARLY').toUpperCase() as ResetPeriod,
          padWidth: r.padWidth ? Number(r.padWidth) : 4,
          headerAddress: r.headerAddress || null,
          headerPhone: r.headerPhone || null,
          headerEmail: r.headerEmail || null,
        };
        checkDistrictInput(data);
        const existing = await this.prisma.district.findUnique({ where: { entityId_code: { entityId: entity.id, code: data.code } } });
        if (existing) {
          await this.prisma.district.update({ where: { id: existing.id }, data });
          updated++;
        } else {
          await this.prisma.district.create({ data: { ...data, entityId: entity.id } });
          created++;
        }
      } catch (e: any) {
        errors.push(`Row ${i + 2}: ${e?.response?.message ?? e.message}`);
      }
    }
    await this.audit.log(u, 'IMPORT', 'District', null, null, { created, updated, errors });
    return { created, updated, errors };
  }

  /** Next PO / WO / EST number for every district the user can see (S13). */
  @Get('districts/numbering-summary')
  async numberingSummary(@CurrentUser() u: AuthUser) {
    const districts = await this.prisma.district.findMany({ where: u.allDistricts ? {} : { id: { in: u.districtIds } }, select: { id: true } });
    const out: Record<string, Record<string, { preview: string; highestIssued: number }>> = {};
    for (const d of districts) {
      out[d.id] = {};
      for (const t of ['PO', 'WO', 'EST'] as DocType[]) {
        const p = await this.numbering.preview(d.id, t);
        out[d.id][t] = { preview: p.preview, highestIssued: p.highestIssued };
      }
    }
    return out;
  }

  @Get('districts/:id/numbering')
  async numberingInfo(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    assertDistrict(u, id);
    const types: DocType[] = ['PO', 'WO', 'EST'];
    return Object.fromEntries(await Promise.all(types.map(async (t) => [t, await this.numbering.preview(id, t)] as const)));
  }

  @Roles('SUPER_ADMIN', 'ADMIN')
  @Put('districts/:id/numbering/:docType')
  async setNext(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('docType') docType: DocType, @Body('nextValue') nextValue: number) {
    if (!['PO', 'WO', 'EST'].includes(docType)) throw fail.bad('Document type must be PO, WO or EST.');
    const before = await this.numbering.preview(id, docType);
    const r = await this.numbering.setNext(id, docType, Number(nextValue));
    await this.audit.log(u, 'SET_NEXT_NUMBER', 'District', id, before, { docType, ...r });
    return r;
  }

  // ---------- Sites ----------
  @Get('sites')
  sites(@CurrentUser() u: AuthUser, @Query('districtId') districtId?: string, @Query('all') all?: string) {
    const where: Prisma.SiteWhereInput = { ...districtWhere(u) };
    if (districtId) {
      assertDistrict(u, districtId);
      where.districtId = districtId;
    }
    if (!all) where.active = true;
    return this.prisma.site.findMany({ where, orderBy: { name: 'asc' }, include: { district: { select: { name: true, code: true } } } });
  }

  @Roles('SUPER_ADMIN', 'ADMIN')
  @Post('sites')
  async createSite(@CurrentUser() u: AuthUser, @Body() body: any) {
    const data: any = pick(body, SITE_FIELDS as any);
    assertDistrict(u, data.districtId);
    if (data.code !== undefined) data.code = siteCodeOf(data.code);
    if (!data.name?.trim()) throw fail.bad('Site name is required.', 'Example: AV School, Nagercoil - Block B.');
    await this.siteCodeFree(data.districtId, null, data.code);
    const s = await this.prisma.site.create({ data });
    await this.audit.log(u, 'CREATE', 'Site', s.id, null, s);
    return s;
  }

  @Roles('SUPER_ADMIN', 'ADMIN')
  @Patch('sites/:id')
  async updateSite(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: any) {
    const old = await this.prisma.site.findUnique({ where: { id } });
    if (!old) throw fail.notFound('Site');
    assertDistrict(u, old.districtId);
    const data: any = pick(body, SITE_FIELDS as any);
    if (data.districtId) assertDistrict(u, data.districtId);
    if (data.code !== undefined) data.code = siteCodeOf(data.code);
    await this.siteCodeFree(data.districtId ?? old.districtId, id, data.code);
    const s = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.site.update({ where: { id }, data });
      // a new code: the site's orders take it (AVARA/05/26-27 becomes AVRJP/05/26-27)
      if (data.code !== undefined && (old.code ?? null) !== (data.code ?? null))
        for (const r of await this.numbering.recodeSite(tx, id, old.code, data.code))
          await this.audit.log(u, 'RENUMBER', 'Order', r.orderId, { number: r.from }, { number: r.to, reason: `Site code changed to ${data.code ?? 'none'}` }, tx);
      return saved;
    });
    await this.audit.log(u, 'UPDATE', 'Site', id, old, s);
    return s;
  }

  /** Site codes go into order numbers, so two sites of one organisation never share one. */
  private async siteCodeFree(districtId: string | undefined, exceptId: string | null, code: string | null | undefined) {
    if (!code || !districtId) return;
    const district = await this.prisma.district.findUnique({ where: { id: districtId }, select: { entityId: true } });
    if (!district) throw fail.notFound('The district');
    const taken = await this.prisma.site.findFirst({ where: { code, district: { entityId: district.entityId }, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { name: true } });
    if (taken) throw fail.conflict(`Site code ${code} is already used by ${taken.name}.`, 'Use a different code.');
  }

  @Get('sites/:id/shops')
  async siteShops(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    const site = await this.prisma.site.findUnique({ where: { id }, select: { districtId: true } });
    if (!site) throw fail.notFound('Site');
    assertDistrict(u, site.districtId);
    const links = await this.prisma.siteVendor.findMany({ where: { siteId: id, vendor: { active: true } }, include: { vendor: { select: { id: true, name: true, address: true, gstin: true } } }, orderBy: { vendor: { name: 'asc' } } });
    return links.map((link) => link.vendor);
  }

  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Post('sites/:id/shops')
  async addSiteShop(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: { vendorId?: string; name?: string; gstin?: string; address?: string; phone?: string }) {
    const site = await this.prisma.site.findUnique({ where: { id }, select: { districtId: true } });
    if (!site) throw fail.notFound('Site');
    assertDistrict(u, site.districtId);
    let vendor: { id: string; name: string } | null = null;
    if (typeof body.vendorId === 'string' && body.vendorId) {
      vendor = await this.prisma.vendor.findFirst({ where: { id: body.vendorId, active: true }, select: { id: true, name: true } });
      if (!vendor) throw fail.notFound('The shop');
    } else {
      const data: any = pick(body, VENDOR_FIELDS as any);
      cleanVendor(data);
      data.name = String(data.name ?? '').trim();
      if (!data.name) throw fail.bad('Enter a shop name.');
      const duplicate = await this.prisma.vendor.findFirst({ where: { active: true, name: { equals: data.name, mode: 'insensitive' } }, select: { id: true, name: true } });
      if (duplicate) throw fail.conflict(`${duplicate.name} is already in Vendor Masters. Search for it above and add it to this site.`);
      if (data.gstin) {
        const byGstin = await this.prisma.vendor.findUnique({ where: { gstin: data.gstin }, select: { id: true, name: true } });
        if (byGstin) throw fail.conflict(`That GSTIN belongs to ${byGstin.name}. Search for that shop above and add it to this site.`);
      }
      vendor = await this.prisma.$transaction(async (tx) => {
        const created = await tx.vendor.create({ data });
        await tx.siteVendor.create({ data: { siteId: id, vendorId: created.id } });
        await this.audit.log(u, 'CREATE', 'Vendor', created.id, null, created, tx);
        await this.audit.log(u, 'CREATE', 'SiteShop', id, null, { vendorId: created.id, name: created.name }, tx);
        return { id: created.id, name: created.name };
      });
      return { ok: true, created: true, shop: vendor };
    }
    const existing = await this.prisma.siteVendor.findUnique({ where: { siteId_vendorId: { siteId: id, vendorId: vendor.id } } });
    if (!existing) {
      await this.prisma.siteVendor.upsert({ where: { siteId_vendorId: { siteId: id, vendorId: vendor.id } }, create: { siteId: id, vendorId: vendor.id }, update: {} });
      await this.audit.log(u, 'CREATE', 'SiteShop', id, null, { vendorId: vendor.id, name: vendor.name });
    }
    return { ok: true };
  }

  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Delete('sites/:id/shops/:vendorId')
  async removeSiteShop(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('vendorId') vendorId: string) {
    const site = await this.prisma.site.findUnique({ where: { id }, select: { districtId: true } });
    if (!site) throw fail.notFound('Site');
    assertDistrict(u, site.districtId);
    const removed = await this.prisma.siteVendor.deleteMany({ where: { siteId: id, vendorId } });
    if (removed.count) await this.audit.log(u, 'DELETE', 'SiteShop', id, { vendorId }, null);
    return { ok: true };
  }

  // ---------- Vendors ----------
  @Get('vendors')
  vendors(@Query('q') q?: string, @Query('gstin') gstin?: string) {
    const where: Prisma.VendorWhereInput = { active: true };
    if (gstin) where.gstin = normalizeGstin(gstin);
    if (q) where.OR = [{ name: { contains: q, mode: 'insensitive' } }, { gstin: { contains: q.toUpperCase() } }, { phone: { contains: q } }];
    return this.prisma.vendor.findMany({ where, orderBy: { name: 'asc' }, take: 100 });
  }

  @Get('vendors/:id')
  async vendor(@Param('id') id: string) {
    const v = await this.prisma.vendor.findUnique({ where: { id } });
    if (!v) throw fail.notFound('Vendor');
    return v;
  }

  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Post('vendors')
  async createVendor(@CurrentUser() u: AuthUser, @Body() body: any) {
    const data: any = pick(body, VENDOR_FIELDS as any);
    cleanVendor(data);
    if (!data.name) throw fail.bad('Vendor name is required.');
    if (data.gstin) {
      const dup = await this.prisma.vendor.findUnique({ where: { gstin: data.gstin } });
      if (dup) throw fail.conflict(`A vendor with GSTIN ${data.gstin} already exists: ${dup.name}.`, 'Use the existing vendor instead.');
    }
    const v = await this.prisma.vendor.create({ data });
    await this.audit.log(u, 'CREATE', 'Vendor', v.id, null, v);
    return v;
  }

  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Patch('vendors/:id')
  async updateVendor(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: any) {
    const old = await this.prisma.vendor.findUnique({ where: { id } });
    if (!old) throw fail.notFound('Vendor');
    const data: any = pick(body, VENDOR_FIELDS as any);
    cleanVendor(data);
    if (data.gstin && data.gstin !== old.gstin) {
      const dup = await this.prisma.vendor.findUnique({ where: { gstin: data.gstin } });
      if (dup) throw fail.conflict(`GSTIN ${data.gstin} belongs to ${dup.name}.`, 'Check the GSTIN.');
    }
    const v = await this.prisma.vendor.update({ where: { id }, data });
    await this.audit.log(u, 'UPDATE', 'Vendor', id, old, v);
    return v;
  }

  // ---------- Items ----------
  @Get('items')
  items(@Query('q') q?: string) {
    return this.prisma.item.findMany({
      where: q ? { OR: [{ description: { contains: q, mode: 'insensitive' } }, { hsn: { startsWith: q } }] } : {},
      orderBy: { description: 'asc' },
      take: 50,
    });
  }

  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Post('items')
  async createItem(@CurrentUser() u: AuthUser, @Body() body: any) {
    const data: any = pick(body, ITEM_FIELDS as any);
    if (!data.description?.trim()) throw fail.bad('Item description is required.');
    const it = await this.prisma.item.create({ data });
    await this.audit.log(u, 'CREATE', 'Item', it.id, null, it);
    return it;
  }

  @Roles('SUPER_ADMIN', 'ADMIN')
  @Patch('items/:id')
  async updateItem(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: any) {
    const old = await this.prisma.item.findUnique({ where: { id } });
    if (!old) throw fail.notFound('Item');
    const it = await this.prisma.item.update({ where: { id }, data: pick(body, ITEM_FIELDS as any) as any });
    await this.audit.log(u, 'UPDATE', 'Item', id, old, it);
    return it;
  }

  // ---------- Units & tax rates ----------
  @Get('units')
  units() {
    return this.prisma.unit.findMany({ where: { active: true }, orderBy: { code: 'asc' } });
  }

  @Roles('SUPER_ADMIN', 'ADMIN')
  @Put('units/:code')
  async upsertUnit(@CurrentUser() u: AuthUser, @Param('code') code: string, @Body() body: { name?: string; active?: boolean }) {
    const c = code.toUpperCase();
    const unit = await this.prisma.unit.upsert({
      where: { code: c },
      create: { code: c, name: body.name ?? c, active: body.active ?? true },
      update: { name: body.name, active: body.active },
    });
    await this.audit.log(u, 'UPSERT', 'Unit', c, null, unit);
    return unit;
  }

  @Get('tax-rates')
  async taxRates() {
    const rows = await this.prisma.taxRate.findMany({ where: { active: true }, orderBy: { rate: 'asc' } });
    return rows.map((r) => Number(r.rate));
  }

  @Roles('SUPER_ADMIN', 'ADMIN')
  @Put('tax-rates/:rate')
  async upsertTaxRate(@CurrentUser() u: AuthUser, @Param('rate') rate: string, @Body('active') active = true) {
    const r = Number(rate);
    if (isNaN(r) || r < 0 || r > 100) throw fail.bad('Tax rate must be between 0 and 100.');
    const row = await this.prisma.taxRate.upsert({ where: { rate: r }, create: { rate: r, active }, update: { active } });
    await this.audit.log(u, 'UPSERT', 'TaxRate', rate, null, row);
    return row;
  }
}
