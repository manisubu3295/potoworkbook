import { Body, Controller, Delete, Get, Param, Post, Put, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { copyLines, displayDate, EntityQuotationContent, OrderContent, toLocalIso } from '@pow/core';
import type { Response } from 'express';
import { AuditService } from '../audit/audit.service';
import { AuthUser, isAdmin } from '../common/auth-user';
import { CurrentUser, Roles } from '../common/decorators';
import { fail } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { assertDistrict } from '../common/scope';
import { contentTotals, dec, DocumentsService } from '../documents/documents.service';
import { renderDocumentHtml, RenderDoc } from '../documents/render';
import { estimateHeader, sanitizeQuotationContent } from '../documents/sanitize';
import { SettingsService } from '../masters/settings.service';
import { NumberingService } from '../numbering/numbering.service';

/**
 * Internal Estimate (Rate Statement): issued by the ordering entity on its OWN letterhead, from the order's items,
 * titled INTERNAL ESTIMATE or RATE STATEMENT, on a header typed by the user that cannot carry a store's name or GSTIN.
 * Its printed number uses a random quotation format, not a displayed sequence. One per order.
 */
/** The only titles an estimate may carry: it stays the organisation's internal document, never a quotation. */
const ESTIMATE_TITLES = ['QUOTATION', 'RATE STATEMENT'];
const MAX_PER_PURCHASE = 10;
const QUOTATION_LAYOUT_COUNT = 50;
const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/** Quotation GST is included by default; when switched off, printed and stored totals exclude tax. */
function estimateTotals(content: EntityQuotationContent) {
  if (content.includeGst === true) return contentTotals(content);
  return contentTotals({
    ...content,
    lines: (content.lines ?? []).map((line) => ({ ...line, gstRate: null })),
    // With GST disabled, ignore TCS charges as well as tax on charges.
    charges: (content.charges ?? []).filter((charge) => !/\bTCS\b/i.test(charge.label)).map((charge) => ({ ...charge, taxable: false })),
    amountInWords: null,
  });
}

/** The percentage the user gives for an estimate: added to (or, if negative, taken off) the bill's rates. */
function marginOf(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < -50 || n > 200) throw fail.bad('The percentage must be a number between -50 and 200.', 'For example 5 for bill rate + 5 %.');
  return Math.round(n * 100) / 100 || null;
}

/** How the estimate's rates were set, printed on it and shown in lists and exports. */
/**
 * The estimate's printed date: the day it was made, or any date the user chooses.
 */
export function estimateDateOf(e: { createdAt: Date; content: unknown }): string {
  const made = toLocalIso(e.createdAt);
  const chosen = (e.content as any)?.estimateDate;
  return typeof chosen === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(chosen) ? chosen : made;
}

export function ratesLabel(c: { pricing?: { basis?: string; marginPct?: number | null } } | null | undefined) {
  const p = c?.pricing?.marginPct;
  if (c?.pricing?.basis === 'MARGIN' && p) return `Bill rate ${p > 0 ? '+' : '−'} ${Math.abs(p)}%`;
  if (c?.pricing?.basis === 'OWN') return 'Own rates';
  return 'Bill rate';
}

@ApiTags('estimates')
@Controller()
export class EstimateController {
  constructor(private prisma: PrismaService, private docs: DocumentsService, private numbering: NumberingService, private audit: AuditService, private settings: SettingsService) {}

  private async order(u: AuthUser, orderId: string) {
    const o = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!o) throw fail.notFound('The order');
    assertDistrict(u, o.districtId);
    return o;
  }

  /** The estimate and what it belongs to: its order when one exists, otherwise the purchase (bill) it was made from. */
  private async load(u: AuthUser, id: string) {
    const e = await this.prisma.estimate.findUnique({ where: { id } });
    if (!e) throw fail.notFound('The quotation');
    if (e.orderId) return { e, o: await this.order(u, e.orderId) };
    const b = e.billId ? await this.prisma.bill.findUnique({ where: { id: e.billId } }) : null;
    if (!b) throw fail.notFound('The quotation');
    assertDistrict(u, b.districtId);
    return { e, o: null };
  }

  private async sourceShop(siteId: string, name: unknown, billId?: string | null) {
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 300) throw fail.bad('Select a valid shop reference.');
    const assigned = await this.prisma.siteVendor.findFirst({ where: { siteId, vendor: { active: true, name: { equals: name.trim(), mode: 'insensitive' } } }, select: { vendor: { select: { name: true, address: true, gstin: true } } } });
    if (assigned) return assigned.vendor;
    if (billId) {
      const bill = await this.prisma.bill.findUnique({ where: { id: billId } });
      const scannedShop = bill && scannedShopFromBill(bill);
      if (scannedShop?.name && scannedShop.name.localeCompare(name.trim(), undefined, { sensitivity: 'accent' }) === 0) return scannedShop;
    }
    throw fail.bad('That shop is not in this site’s Vendor Master. Add it to the site’s Shop master first.');
  }

  /** Make the estimate from the checked items list, before the PO/WO. This is the usual way. */
  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Post('purchases/:billId/estimate')
  async fromBill(@CurrentUser() u: AuthUser, @Param('billId') billId: string, @Body() body: { title?: string; marginPct?: number | string | null; sourceShopName?: string; draftLayout?: number; draftColor?: string }) {
    const pct = marginOf(body.marginPct);
    const b = await this.prisma.bill.findUnique({ where: { id: billId } });
    if (!b || b.kind !== 'BILL') throw fail.notFound('The purchase');
    assertDistrict(u, b.districtId);
    if (b.status !== 'REVIEWED' && b.status !== 'PO_CREATED') throw fail.bad('Check the items list first.', 'Open the items, check them and save.');
    if ((await this.prisma.estimate.count({ where: { billId } })) >= MAX_PER_PURCHASE) throw fail.bad(`A purchase can have at most ${MAX_PER_PURCHASE} quotations.`, 'Open one of them and change its rates instead.');
    const order = b.orderId ? await this.prisma.order.findUnique({ where: { id: b.orderId } }) : null;
    if (order?.status === 'CANCELLED') throw fail.bad('The order for this purchase is cancelled.');
    const site = await this.prisma.site.findUniqueOrThrow({ where: { id: b.siteId }, include: { district: { include: { entity: true } } } });
    const d = (b.data ?? {}) as any;
    const lines = copyLines(d.lines ?? []).map((l: any, i: number) => ({ ...l, amountOverride: d.lines?.[i]?.amountOverride }));
    const content = estimateContent(site, body.title, {
      lines,
      charges: d.charges ?? [],
      supplyType: d.supplyType,
      overrides: Object.fromEntries(Object.entries(d.overrides ?? {}).filter(([k]) => !k.startsWith('lines.'))) as any,
      roundToRupee: d.roundToRupee !== false,
    }, null, pct);
    content.to = siteRecipient(site);
    content.sourceShop = scannedShopFromBill(b);
    if (body.sourceShopName) content.sourceShop = await this.sourceShop(b.siteId, body.sourceShopName, billId);
    if (b.billDate) content.estimateDate = toLocalIso(new Date(new Date(b.billDate).getTime() - 5 * 24 * 60 * 60 * 1000));
    return this.save(u, content, { entityId: b.entityId, districtId: b.districtId, siteId: b.siteId, billId, orderId: order?.id ?? null }, this.requestedLayout(body.draftLayout, null), this.requestedColor(body.draftColor));
  }

  /** For an order made without an items list. */
  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Post('orders/:orderId/estimate')
  async create(@CurrentUser() u: AuthUser, @Param('orderId') orderId: string, @Body() body: { title?: string; marginPct?: number | string | null; sourceShopName?: string; draftLayout?: number; draftColor?: string }) {
    const pct = marginOf(body.marginPct);
    const o = await this.order(u, orderId);
    if (o.status === 'CANCELLED') throw fail.bad('This order is cancelled.');
    const existingEstimates = await this.prisma.estimate.count({ where: { OR: [{ orderId }, ...(o.billId ? [{ billId: o.billId }] : [])] } });
    if (existingEstimates >= MAX_PER_PURCHASE)
      throw fail.bad(`A purchase can have at most ${MAX_PER_PURCHASE} quotations.`, 'Open one of them and change its rates instead.');
    const site = await this.prisma.site.findUniqueOrThrow({ where: { id: o.siteId }, include: { district: { include: { entity: true } } } });
    const c = o.content as unknown as OrderContent;
    const content = estimateContent(site, body.title, { lines: (c.lines ?? []).map((l) => ({ ...l })), charges: c.charges ?? [], supplyType: c.supplyType, overrides: c.overrides, roundToRupee: c.roundToRupee }, c.subject ?? null, pct);
    content.to = siteRecipient(site);
    if (o.billId && c.vendor?.name) content.sourceShop = { name: c.vendor.name, address: c.vendor.address ?? null };
    if (existingEstimates === 0 && o.billId) {
      const bill = await this.prisma.bill.findUnique({ where: { id: o.billId } });
      if (bill) content.sourceShop = scannedShopFromBill(bill);
    }
    if (body.sourceShopName) content.sourceShop = await this.sourceShop(o.siteId, body.sourceShopName, o.billId);
    if (o.billDate) content.estimateDate = toLocalIso(new Date(new Date(o.billDate).getTime() - 5 * 24 * 60 * 60 * 1000));
    return this.save(u, content, { entityId: o.entityId, districtId: o.districtId, siteId: o.siteId, billId: o.billId, orderId }, this.requestedLayout(body.draftLayout, null), this.requestedColor(body.draftColor));
  }

  private requestedLayout(requested: number | undefined, fallback: number | null): number | undefined {
    if (requested === undefined) return fallback ?? undefined;
    if (!Number.isInteger(requested) || requested < 0 || requested >= QUOTATION_LAYOUT_COUNT) throw fail.bad('Choose a quotation design from 1 to 50.');
    return requested;
  }

  private requestedColor(color: string | undefined): string | undefined {
    if (color === undefined || color === '') return undefined;
    if (!HEX_COLOR.test(color)) throw fail.bad('Choose a valid quotation color.');
    return color.toLowerCase();
  }

  private async saveSiteQuotationTemplate(u: AuthUser, siteId: string, body: { layout?: number; color?: string }) {
    if (!Number.isInteger(body?.layout) || body.layout! < 0 || body.layout! >= QUOTATION_LAYOUT_COUNT) throw fail.bad('Choose a quotation design from 1 to 50.');
    if (body.color !== undefined && !HEX_COLOR.test(body.color)) throw fail.bad('Choose a valid quotation color.');
    const site = await this.prisma.site.findUnique({ where: { id: siteId }, select: { id: true, name: true, districtId: true } });
    if (!site) throw fail.notFound('The site');
    assertDistrict(u, site.districtId);
    const layout = body.layout!;
    const key = `quotationTemplate:site:${siteId}`;
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('quotation-layout-global'))::text`;
      const sites = await tx.setting.findMany({ where: { key: { startsWith: 'quotationTemplate:site:' } }, select: { key: true, value: true } });
      const assignedElsewhere = sites.some((row) => row.key !== key && Number((row.value as any)?.layout) === layout);
      const legacyLayouts = await tx.$queryRaw<{ siteId: string; layout: number }[]>`
        SELECT "siteId", layout FROM (
          SELECT COALESCE(b."siteId", o."siteId") AS "siteId",
            (e."content"->>'draftLayout')::int AS layout,
            ROW_NUMBER() OVER (PARTITION BY COALESCE(b."siteId", o."siteId") ORDER BY e."createdAt" DESC) AS rn
          FROM "Estimate" e
          LEFT JOIN "Bill" b ON b."id" = e."billId"
          LEFT JOIN "Order" o ON o."id" = e."orderId"
          WHERE e."content" ? 'draftLayout' AND e."content"->>'draftLayout' ~ '^[0-9]+$'
        ) recent WHERE rn = 1
      `;
      const sitesWithTemplates = new Set(sites.map((row) => row.key.slice('quotationTemplate:site:'.length)));
      const usedElsewhere = legacyLayouts.some((row) => row.siteId !== siteId && !sitesWithTemplates.has(row.siteId) && row.layout === layout);
      if (assignedElsewhere || usedElsewhere) throw fail.conflict(`Design ${layout + 1} is already assigned to another site. Choose an unused design.`);
      const current = await tx.setting.findUnique({ where: { key } });
      const currentValue = (current?.value ?? {}) as Record<string, unknown>;
      await tx.setting.upsert({ where: { key }, create: { key, value: { layout, ...(body.color ? { color: body.color.toLowerCase() } : {}) } }, update: { value: { ...currentValue, layout, ...(body.color ? { color: body.color.toLowerCase() } : {}) } } });
    });
    await this.audit.log(u, 'UPDATE', 'Setting', key, null, { siteId, layout, color: body.color ?? null });
  }

  private async save(u: AuthUser, content: EntityQuotationContent, to: { entityId: string; districtId: string; siteId: string; billId: string | null; orderId: string | null }, preferredLayout?: number, preferredColor?: string) {
    const totals = estimateTotals(content);
    const e = await this.prisma.$transaction(async (tx) => {
      // Reserve layouts across all sites so each site's saved quotation design is structurally unique.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('quotation-layout-global'))::text`;
      const count = await tx.estimate.count({ where: to.billId ? { billId: to.billId } : { orderId: to.orderId } });
      if (count >= MAX_PER_PURCHASE) throw fail.bad(`A purchase can have at most ${MAX_PER_PURCHASE} quotations.`);
      const siteKey = `quotationTemplate:site:${to.siteId}`;
      const siteTemplate = await tx.setting.findUnique({ where: { key: siteKey } });
      const assigned = await tx.setting.findMany({ where: { key: { startsWith: 'quotationTemplate:site:' } }, select: { key: true, value: true } });
      const sitesWithTemplates = new Set(assigned.map((row) => row.key.slice('quotationTemplate:site:'.length)));
      const assignedElsewhere = new Set(assigned
        .filter((row) => row.key !== siteKey)
        .map((row) => Number((row.value as any)?.layout))
        .filter((layout) => Number.isInteger(layout) && layout >= 0 && layout < QUOTATION_LAYOUT_COUNT));
      const usedQuotes = await tx.$queryRaw<{ siteId: string; layout: number }[]>`
        SELECT "siteId", layout FROM (
          SELECT COALESCE(b."siteId", o."siteId") AS "siteId",
            (e."content"->>'draftLayout')::int AS layout,
            ROW_NUMBER() OVER (PARTITION BY COALESCE(b."siteId", o."siteId") ORDER BY e."createdAt" DESC) AS rn
          FROM "Estimate" e
          LEFT JOIN "Bill" b ON b."id" = e."billId"
          LEFT JOIN "Order" o ON o."id" = e."orderId"
          WHERE e."content" ? 'draftLayout' AND e."content"->>'draftLayout' ~ '^[0-9]+$'
        ) recent WHERE rn = 1
      `;
      const otherSiteLayouts = new Set(usedQuotes.filter((row) => row.siteId !== to.siteId && !sitesWithTemplates.has(row.siteId)).map((row) => row.layout));
      for (const layout of otherSiteLayouts) assignedElsewhere.add(layout);
      const savedLayout = Number((siteTemplate?.value as any)?.layout);
      const hasSavedLayout = Number.isInteger(savedLayout) && savedLayout >= 0 && savedLayout < QUOTATION_LAYOUT_COUNT;
      const requested = Number.isInteger(preferredLayout) ? preferredLayout : undefined;
      const savedColor = HEX_COLOR.test(String((siteTemplate?.value as any)?.color ?? '')) ? String((siteTemplate?.value as any).color).toLowerCase() : undefined;
      const appliedColor = preferredColor ?? savedColor;
      if (requested !== undefined && assignedElsewhere.has(requested)) throw fail.conflict(`Design ${requested + 1} is already assigned to another site.`);
      if (requested !== undefined) {
        content.draftLayout = requested;
        const value = { ...(siteTemplate?.value as any ?? {}), layout: requested, ...(appliedColor ? { color: appliedColor } : {}) };
        await tx.setting.upsert({ where: { key: siteKey }, create: { key: siteKey, value }, update: { value } });
      } else if (hasSavedLayout) {
        content.draftLayout = savedLayout;
        if (preferredColor) {
          const value = { ...(siteTemplate?.value as any ?? {}), layout: savedLayout, color: appliedColor };
          await tx.setting.upsert({ where: { key: siteKey }, create: { key: siteKey, value }, update: { value } });
        }
      } else {
        const available = Array.from({ length: QUOTATION_LAYOUT_COUNT }, (_, i) => i).filter((i) => !assignedElsewhere.has(i));
        const layout = requested ?? available[0];
        if (layout === undefined) throw fail.bad('All 50 quotation designs are assigned to other sites. Add more distinct layouts before assigning another site.');
        content.draftLayout = layout;
        const value = { layout, ...(appliedColor ? { color: appliedColor } : {}) };
        await tx.setting.upsert({ where: { key: siteKey }, create: { key: siteKey, value }, update: { value } });
      }
      if (appliedColor) content.draftColor = appliedColor;
      const created = await tx.estimate.create({ data: { orderId: to.orderId, billId: to.billId, title: content.title, content: content as any, grandTotal: dec(totals.grandTotal), createdById: u.id } });
      const alloc = await this.numbering.allocate(tx, { entityId: to.entityId, districtId: to.districtId, siteId: to.siteId, docType: 'EST', date: created.createdAt, userId: u.id, estimateId: created.id, draftReference: { date: content.estimateDate || toLocalIso(created.createdAt) } });
      const done = await tx.estimate.update({ where: { id: created.id }, data: { number: alloc.number } });
      await this.audit.log(u, 'CREATE', 'Estimate', created.id, null, { orderId: to.orderId, billId: to.billId, number: alloc.number, title: content.title }, tx);
      return done;
    });
    return { id: e.id, number: e.number };
  }

  @Get('estimates/:id')
  async get(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    const { e, o } = await this.load(u, id);
    const owner = o ?? (e.billId ? await this.prisma.bill.findUniqueOrThrow({ where: { id: e.billId } }) : null);
    const header = owner ? await defaultEstimateHeader(this.prisma, this.docs, this.settings, owner.entityId, owner.districtId, owner.siteId) : null;
    const site = owner ? await this.prisma.site.findUniqueOrThrow({ where: { id: owner.siteId }, include: { district: { include: { entity: true } } } }) : null;
    const billId = e.billId ?? o?.billId;
    const linkedBill = billId ? await this.prisma.bill.findUnique({ where: { id: billId } }) : null;
    const sourceShopSuggestion = linkedBill ? scannedShopFromBill(linkedBill) : null;
    const savedShop = (e.content as any)?.sourceShop;
    const firstEstimate = await this.prisma.estimate.findFirst({ where: e.billId ? { billId: e.billId } : { orderId: e.orderId ?? undefined }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true } });
    const displayedShop = firstEstimate?.id === e.id && sourceShopSuggestion ? sourceShopSuggestion : savedShop ?? sourceShopSuggestion;
    const siteQuotationTemplate = owner ? await this.prisma.setting.findUnique({ where: { key: `quotationTemplate:site:${owner.siteId}` } }) : null;
    const siteQuotationLayout = Number((siteQuotationTemplate?.value as any)?.layout);
    const assigned = owner ? await this.prisma.siteVendor.findMany({ where: { siteId: owner.siteId, vendor: { active: true } }, select: { vendor: { select: { name: true, address: true, gstin: true } } }, orderBy: { vendor: { name: 'asc' } } }) : [];
    const shops = new Map<string, { name: string; address: string | null; gstin: string | null }>();
    for (const { vendor } of assigned) shops.set(vendor.name.trim().toLocaleLowerCase(), vendor);
    for (const shop of [savedShop, sourceShopSuggestion]) if (shop?.name?.trim()) shops.set(shop.name.trim().toLocaleLowerCase(), shop);
    return {
      ...e,
      content: displayedShop ? { ...(e.content as any), sourceShop: displayedShop } : e.content,
      defaultHeader: header,
      defaultRecipient: site ? siteRecipient(site) : null,
      siteId: owner?.siteId ?? null,
      siteQuotationLayout: Number.isInteger(siteQuotationLayout) && siteQuotationLayout >= 0 && siteQuotationLayout < QUOTATION_LAYOUT_COUNT ? siteQuotationLayout : null,
      shops: [...shops.values()],
      editable: this.editable(u, o?.status ?? null),
      canEditDate: o?.status !== 'CANCELLED' && (u.role !== 'STAFF' || this.editable(u, o?.status ?? null)),
      order: o && { id: o.id, type: o.type, status: o.status, number: o.number, revision: o.revision, siteId: o.siteId },
      billId: e.billId,
    };
  }

  private editable(u: AuthUser, orderStatus: string | null) {
    if (u.role === 'VIEWER') return false;
    if (!orderStatus) return true;
    // the estimate is part of the record once the order is approved; only an admin may correct it then
    return orderStatus === 'APPROVED' ? isAdmin(u) : orderStatus !== 'CANCELLED';
  }

  /** Correct only the quotation's date, at any stage (approved included). Admins and Viewers may do this. */
  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF', 'VIEWER')
  @Put('estimates/:id/date')
  async setDate(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: { estimateDate?: string | null }) {
    const { e, o } = await this.load(u, id);
    if (o?.status === 'CANCELLED') throw fail.bad('The order for this quotation is cancelled.');
    if (u.role === 'STAFF' && !this.editable(u, o?.status ?? null)) throw fail.forbidden('This quotation can no longer be edited.');
    const v = body?.estimateDate;
    if (v != null && v !== '' && (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(+new Date(v)))) throw fail.bad('The quotation date is not a valid date.');
    const before = estimateDateOf(e);
    const made = toLocalIso(e.createdAt);
    const content = { ...((e.content ?? {}) as any), estimateDate: v && v !== made ? v : null };
    await this.prisma.estimate.update({ where: { id }, data: { content } });
    const after = estimateDateOf({ createdAt: e.createdAt, content });
    await this.audit.log(u, 'EDIT_DATES', 'Estimate', id, { estimateDate: before }, { estimateDate: after });
    return { ok: true, estimateDate: after };
  }

  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Put('estimates/:id')
  async update(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: { content: any; saveHeaderAsDefault?: boolean }) {
    const { e, o } = await this.load(u, id);
    if (!this.editable(u, o?.status ?? null)) throw fail.forbidden('This quotation can no longer be edited.');
    if (body.saveHeaderAsDefault && !isAdmin(u)) throw fail.forbidden('Only an admin can change the default quotation header.');
    const prev = e.content as unknown as EntityQuotationContent;
    const content = sanitizeQuotationContent(body.content, prev) as EntityQuotationContent & { estimateDate?: string | null };
    const owner = o ?? (e.billId ? await this.prisma.bill.findUniqueOrThrow({ where: { id: e.billId } }) : null);
    if (content.sourceShop?.name?.trim()) {
      if (!owner) throw fail.bad('The quotation has no site for its shop master.');
      content.sourceShop = await this.sourceShop(owner.siteId, content.sourceShop.name, o?.billId ?? e.billId);
    } else content.sourceShop = null;
    const made = toLocalIso(e.createdAt);
    const asked = body.content?.estimateDate !== undefined ? body.content.estimateDate : (prev as any).estimateDate;
    if (asked != null && asked !== '') {
      if (typeof asked !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(asked) || isNaN(+new Date(asked))) throw fail.bad('The quotation date is not a valid date.');
      content.estimateDate = asked === made ? null : asked;
    } else content.estimateDate = null;
    if (!ESTIMATE_TITLES.includes(content.title)) content.title = 'QUOTATION';
    if (content.header) await this.notAStore(content.header, o?.billId ?? e.billId);
    const totals = estimateTotals(content);
    if (owner && Number.isInteger((body.content as any)?.draftLayout) && ((body.content as any).draftLayout !== (prev as any).draftLayout || (body.content as any).draftColor !== (prev as any).draftColor)) {
      await this.saveSiteQuotationTemplate(u, owner.siteId, { layout: content.draftLayout!, color: content.draftColor });
    }
    const updated = await this.prisma.estimate.update({ where: { id }, data: { content: content as any, title: content.title, grandTotal: dec(totals.grandTotal) } });
    await this.audit.log(u, 'EDIT', 'Estimate', id, { grandTotal: e.grandTotal, content: prev }, { grandTotal: updated.grandTotal, content });
    if (body.saveHeaderAsDefault && content.header) {
      const headerOwner = owner ?? (await this.prisma.bill.findUniqueOrThrow({ where: { id: e.billId! } }));
      const key = `estimateHeader:site:${headerOwner.siteId}`;
      const before = await this.settings.get<any>(key, null);
      await this.settings.set(key, content.header);
      await this.audit.log(u, 'EDIT', 'Setting', key, before, content.header);
    }
    return { ok: true, updatedAt: updated.updatedAt, grandTotal: updated.grandTotal };
  }

  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Delete('estimates/:id')
  async remove(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    const { e, o } = await this.load(u, id);
    if (!this.editable(u, o?.status ?? null)) throw fail.forbidden('This quotation can no longer be deleted.');
    await this.prisma.$transaction(async (tx) => {
      await tx.estimate.delete({ where: { id } });
      await this.audit.log(
        u,
        'DELETE',
        'Estimate',
        id,
        { orderId: e.orderId, billId: e.billId, number: e.number, title: e.title, grandTotal: Number(e.grandTotal) },
        null,
        tx,
      );
    });
    return { ok: true };
  }

  /**
   * The estimate is the organisation's own document: its header may not carry a store's name or GSTIN
   * (integrity rule, section 9: never generate documents in a vendor's name, GSTIN or letterhead).
   */
  private async notAStore(h: NonNullable<EntityQuotationContent['header']>, billId: string | null) {
    const norm = (v: string | null | undefined) => (v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const gstin = norm(h.gstin);
    const name = norm(h.orgName);
    const bill = billId ? await this.prisma.bill.findUnique({ where: { id: billId } }) : null;
    const vendors = await this.prisma.vendor.findMany({
      where: { OR: [...(gstin ? [{ gstin }] : []), ...(h.orgName ? [{ name: { equals: h.orgName.trim(), mode: 'insensitive' as const } }] : [])] },
      take: 1,
    });
    const hit =
      vendors[0]?.name ??
      (bill && ((gstin && norm(bill.vendorGstin) === gstin) || (name && norm(bill.vendorName) === name)) ? bill.vendorName : null);
    if (hit) throw fail.bad(`The header cannot carry the name or GSTIN of the store ${hit}.`, 'A quotation is issued by your own organisation. Use its name, address and GSTIN.');
  }

  @Get('estimates/:id/preview')
  async preview(@CurrentUser() u: AuthUser, @Param('id') id: string, @Query('layout') layoutValue: string | undefined, @Res() res: Response) {
    await this.load(u, id);
    const layout = layoutValue === undefined ? undefined : Number(layoutValue);
    if (layoutValue !== undefined && (!Number.isInteger(layout) || layout! < 0 || layout! >= QUOTATION_LAYOUT_COUNT)) {
      throw fail.bad('Quotation layout must be a whole number from 0 to 49.');
    }
    const h = await estimateHtml(this.prisma, this.docs, id, layout);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:");
    res.send(h.html);
  }

  @Get('estimates/:id/pdf')
  async pdf(@CurrentUser() u: AuthUser, @Param('id') id: string, @Res() res: Response) {
    await this.load(u, id);
    const h = await estimateHtml(this.prisma, this.docs, id);
    const pdf = await this.docs.renderPdf(h.html, h.footer);
    await this.audit.log(u, 'EXPORT', 'Estimate', id, null, { format: 'pdf' });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${h.fileName}"`);
    res.send(pdf);
  }
}

export async function estimateHtml(prisma: PrismaService, docs: DocumentsService, id: string, layoutOverride?: number) {
  const e = await prisma.estimate.findUniqueOrThrow({ where: { id } });
  const o = e.orderId ? await prisma.order.findUniqueOrThrow({ where: { id: e.orderId } }) : null;
  const b = !o && e.billId ? await prisma.bill.findUniqueOrThrow({ where: { id: e.billId } }) : null;
  const owner = (o ?? b)!;
  const [entity, site] = await Promise.all([
    prisma.entity.findUniqueOrThrow({ where: { id: owner.entityId } }),
    prisma.site.findUniqueOrThrow({ where: { id: owner.siteId } }),
  ]);
  const cfg = (await docs.templateFor(owner.entityId)).config;
  const c = e.content as unknown as EntityQuotationContent;
  const sourceBillId = e.billId ?? o?.billId;
  const sourceBill = sourceBillId ? await prisma.bill.findUnique({ where: { id: sourceBillId } }) : null;
  const firstEstimate = await prisma.estimate.findFirst({ where: e.billId ? { billId: e.billId } : { orderId: e.orderId ?? undefined }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true } });
  const scannedShop = sourceBill ? scannedShopFromBill(sourceBill) : null;
  const sourceShop = firstEstimate?.id === e.id && scannedShop ? scannedShop : c.sourceShop ?? scannedShop;
  const sourceShopName = sourceShop?.name?.trim();
  const shopMaster = sourceShopName
    ? await prisma.siteVendor.findFirst({ where: { siteId: owner.siteId, vendor: { name: { equals: sourceShopName, mode: 'insensitive' } } }, select: { vendor: { select: { gstin: true } } } })
    : null;
  const vendorMaster = !shopMaster?.vendor.gstin && sourceShopName
    ? await prisma.vendor.findFirst({ where: { name: { equals: sourceShopName, mode: 'insensitive' } }, select: { gstin: true } })
    : null;
  const linkedBill = sourceShopName && !shopMaster?.vendor.gstin && !vendorMaster?.gstin
    ? await prisma.bill.findFirst({
        where: { ...(o ? { orderId: o.id } : { id: e.billId ?? undefined }), vendorName: { equals: sourceShopName, mode: 'insensitive' } },
        select: { vendorGstin: true },
      })
    : null;
  const shopGstin = sourceShop?.gstin || shopMaster?.vendor.gstin || vendorMaster?.gstin || linkedBill?.vendorGstin || null;
  const h = sourceShop?.name?.trim()
    ? { orgName: sourceShop.name, address: sourceShop.address ?? null, trustLine: null, phones: null, email: null, gstin: shopGstin }
    : c.header?.orgName || c.header?.address ? c.header : await defaultEstimateHeader(prisma, docs, new SettingsService(prisma as any), owner.entityId, owner.districtId, owner.siteId);
  const lh = { orgName: h!.orgName || entity.name, trustLine: h!.trustLine, address: h!.address, phones: h!.phones, email: h!.email, gstin: h!.gstin, logoDataUrl: null };
  const totals = estimateTotals(c);
  const doc: RenderDoc = {
    kind: 'ESTIMATE',
    draftLayout: layoutOverride ?? c.draftLayout,
    draftColor: c.draftColor,
    title: c.title === 'RATE STATEMENT' ? 'RATE STATEMENT' : 'QUOTATION',
    status: 'APPROVED',
    number: e.number,
    draftRef: e.number ?? '',
    docDate: estimateDateOf(e) as any,
    letterhead: lh,
    refs: [],
    includeGst: c.includeGst === true,
    party: { label: 'For', name: c.to?.name ?? site.name, address: c.to?.address },
    subject: c.subject,
    referenceText: c.referenceText,
    referenceDate: c.referenceDate,
    lines: c.lines ?? [],
    charges: c.includeGst === true ? c.charges ?? [] : (c.charges ?? []).filter((charge) => !/\bTCS\b/i.test(charge.label)).map((charge) => ({ ...charge, taxable: false })),
    totals,
    amountInWords: c.includeGst === true ? c.amountInWords || totals.amountInWords : totals.amountInWords,
    terms: c.terms ?? [],
    notes: c.notes,
    signatory: { label: c.signatory?.label || 'Prepared by', name: c.signatory?.name, designation: c.signatory?.designation, forName: lh.orgName },
    footer: cfg.footer,
    template: cfg,
  };
  const num = e.number ?? 'Quotation';
  return { html: renderDocumentHtml({ ...doc, fields: (await docs.pdfFields()).quotation }), fileName: `Quotation-${num.replace(/[^\w-]+/g, '_')}.pdf`, footer: `Quotation ${num}` };
}

function scannedShopFromBill(bill: { vendorName: string | null; vendorGstin: string | null; data: unknown }) {
  const header = (bill.data as any)?.header ?? {};
  const name = header.vendorName || bill.vendorName;
  if (!name?.trim()) return null;
  return {
    name: String(name).trim(),
    address: header.vendorAddress ?? null,
    gstin: header.vendorGstin || bill.vendorGstin || null,
  };
}


/** Header new estimates start with: the saved default for the organisation, else its letterhead details. */
export async function defaultEstimateHeader(prisma: PrismaService, docs: DocumentsService, settings: SettingsService, entityId: string, districtId: string, siteId: string) {
  const saved = estimateHeader(await settings.get<any>(`estimateHeader:site:${siteId}`, null));
  if (saved) return saved;
  const [entity, district, site] = await Promise.all([
    prisma.entity.findUniqueOrThrow({ where: { id: entityId } }),
    prisma.district.findUniqueOrThrow({ where: { id: districtId } }),
    prisma.site.findUniqueOrThrow({ where: { id: siteId } }),
  ]);
  const lh = await docs.letterhead(entity, (await docs.templateFor(entityId)).config, district);
  return { orgName: site.billingName || lh.orgName, trustLine: lh.trustLine ?? null, address: site.billingAddress || site.address || lh.address || null, phones: lh.phones ?? null, email: lh.email ?? null, gstin: site.billingGstin || lh.gstin || null };
}

function siteRecipient(site: { name: string; address: string | null; billingName: string | null; billingAddress: string | null; district: { entity: { trustLine: string | null } } }) {
  return {
    name: site.billingName || site.name,
    address: [site.district.entity.trustLine, site.billingAddress || site.address].filter(Boolean).join('\n') || null,
  };
}

function estimateContent(
  site: { name: string; address: string | null },
  title: string | undefined,
  from: Pick<EntityQuotationContent, 'lines' | 'charges' | 'supplyType' | 'overrides' | 'roundToRupee'>,
  subject: string | null = null,
  pct: number | null = null,
): EntityQuotationContent {
  const f = pct ? 1 + pct / 100 : 1;
  const r2 = (n: number) => Math.round(n * f * 100) / 100;
  const lines = (from.lines ?? []).map((l) => ({
    ...l,
    rate: l.rate != null ? r2(l.rate) : l.rate,
    // lump-sum line (no rate): the amount moves by the same percentage
    amount: l.rate == null && l.amount != null ? r2(l.amount) : l.amount,
    amountOverride: l.amountOverride && l.amountOverride.value != null && pct ? { ...l.amountOverride, value: r2(l.amountOverride.value) } : l.amountOverride,
  }));
  return {
    title: title === 'RATE STATEMENT' ? 'RATE STATEMENT' : 'QUOTATION',
    includeGst: true,
    to: { name: `${site.name} (site)`, address: site.address },
    subject,
    siteName: site.name,
    ...from,
    lines,
    // totals are worked out again from the new rates
    overrides: pct ? {} : from.overrides,
    terms: [],
    notes: null,
    signatory: { label: 'Prepared by', name: null, designation: null },
    pricing: pct ? { basis: 'MARGIN', marginPct: pct } : { basis: 'BILL_RATE' },
  };
}
