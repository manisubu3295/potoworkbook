import { Body, Controller, Get, Param, Post, Put, Res } from '@nestjs/common';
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
 * titled INTERNAL ESTIMATE or RATE STATEMENT (never a quotation), on a header typed by the user that cannot carry a store's name or GSTIN.
 * It is numbered from the entity/district EST series when it is made. One per order.
 */
/** The only titles an estimate may carry: it stays the organisation's internal document, never a quotation. */
const ESTIMATE_TITLES = ['INTERNAL ESTIMATE', 'RATE STATEMENT'];
const MAX_PER_PURCHASE = 10;

/** The percentage the user gives for an estimate: added to (or, if negative, taken off) the bill's rates. */
function marginOf(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < -50 || n > 200) throw fail.bad('The percentage must be a number between -50 and 200.', 'For example 5 for bill rate + 5 %.');
  return Math.round(n * 100) / 100 || null;
}

/** How the estimate's rates were set, printed on it and shown in lists and exports. */
/**
 * The estimate's printed date: the day it was made, or a later day the user chose. Never earlier than the
 * day it was made (integrity rule, section 9); an earlier date belongs in the reference line.
 */
export function estimateDateOf(e: { createdAt: Date; content: unknown }): string {
  const made = toLocalIso(e.createdAt);
  const chosen = (e.content as any)?.estimateDate;
  return typeof chosen === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(chosen) && chosen >= made ? chosen : made;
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
    if (!e) throw fail.notFound('The estimate');
    if (e.orderId) return { e, o: await this.order(u, e.orderId) };
    const b = e.billId ? await this.prisma.bill.findUnique({ where: { id: e.billId } }) : null;
    if (!b) throw fail.notFound('The estimate');
    assertDistrict(u, b.districtId);
    return { e, o: null };
  }

  /** Make the estimate from the checked items list, before the PO/WO. This is the usual way. */
  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Post('purchases/:billId/estimate')
  async fromBill(@CurrentUser() u: AuthUser, @Param('billId') billId: string, @Body() body: { title?: string; marginPct?: number | string | null }) {
    const pct = marginOf(body.marginPct);
    const b = await this.prisma.bill.findUnique({ where: { id: billId } });
    if (!b || b.kind !== 'BILL') throw fail.notFound('The purchase');
    assertDistrict(u, b.districtId);
    if (b.status !== 'REVIEWED' && b.status !== 'PO_CREATED') throw fail.bad('Check the items list first.', 'Open the items, check them and save.');
    if ((await this.prisma.estimate.count({ where: { billId } })) >= MAX_PER_PURCHASE) throw fail.bad(`A purchase can have at most ${MAX_PER_PURCHASE} estimates.`, 'Open one of them and change its rates instead.');
    const order = b.orderId ? await this.prisma.order.findUnique({ where: { id: b.orderId } }) : null;
    if (order?.status === 'CANCELLED') throw fail.bad('The order for this purchase is cancelled.');
    const site = await this.prisma.site.findUniqueOrThrow({ where: { id: b.siteId } });
    const d = (b.data ?? {}) as any;
    const lines = copyLines(d.lines ?? []).map((l: any, i: number) => ({ ...l, amountOverride: d.lines?.[i]?.amountOverride }));
    const content = estimateContent(site, body.title, {
      lines,
      charges: d.charges ?? [],
      supplyType: d.supplyType,
      overrides: Object.fromEntries(Object.entries(d.overrides ?? {}).filter(([k]) => !k.startsWith('lines.'))) as any,
      roundToRupee: d.roundToRupee !== false,
    }, null, pct);
    return this.save(u, content, { entityId: b.entityId, districtId: b.districtId, billId, orderId: order?.id ?? null });
  }

  /** For an order made without an items list. */
  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Post('orders/:orderId/estimate')
  async create(@CurrentUser() u: AuthUser, @Param('orderId') orderId: string, @Body() body: { title?: string; marginPct?: number | string | null }) {
    const pct = marginOf(body.marginPct);
    const o = await this.order(u, orderId);
    if (o.status === 'CANCELLED') throw fail.bad('This order is cancelled.');
    if ((await this.prisma.estimate.count({ where: { OR: [{ orderId }, ...(o.billId ? [{ billId: o.billId }] : [])] } })) >= MAX_PER_PURCHASE)
      throw fail.bad(`A purchase can have at most ${MAX_PER_PURCHASE} estimates.`, 'Open one of them and change its rates instead.');
    const site = await this.prisma.site.findUniqueOrThrow({ where: { id: o.siteId } });
    const c = o.content as unknown as OrderContent;
    const content = estimateContent(site, body.title, { lines: (c.lines ?? []).map((l) => ({ ...l })), charges: c.charges ?? [], supplyType: c.supplyType, overrides: c.overrides, roundToRupee: c.roundToRupee }, c.subject ?? null, pct);
    return this.save(u, content, { entityId: o.entityId, districtId: o.districtId, billId: o.billId, orderId });
  }

  private async save(u: AuthUser, content: EntityQuotationContent, to: { entityId: string; districtId: string; billId: string | null; orderId: string | null }) {
    const totals = contentTotals(content);
    const e = await this.prisma.$transaction(async (tx) => {
      const created = await tx.estimate.create({ data: { orderId: to.orderId, billId: to.billId, title: content.title, content: content as any, grandTotal: dec(totals.grandTotal), createdById: u.id } });
      // the estimate's own date (createdAt) is its real date; the number comes from the EST series of that date
      const alloc = await this.numbering.allocate(tx, { entityId: to.entityId, districtId: to.districtId, docType: 'EST', date: created.createdAt, userId: u.id, estimateId: created.id });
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
    const header = owner ? await defaultEstimateHeader(this.prisma, this.docs, this.settings, owner.entityId, owner.districtId) : null;
    return {
      ...e,
      defaultHeader: header,
      editable: this.editable(u, o?.status ?? null),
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

  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Put('estimates/:id')
  async update(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: { content: any; saveHeaderAsDefault?: boolean }) {
    const { e, o } = await this.load(u, id);
    if (!this.editable(u, o?.status ?? null)) throw fail.forbidden('This estimate can no longer be edited.');
    const prev = e.content as unknown as EntityQuotationContent;
    const content = sanitizeQuotationContent(body.content, prev) as EntityQuotationContent & { estimateDate?: string | null };
    const made = toLocalIso(e.createdAt);
    const asked = body.content?.estimateDate !== undefined ? body.content.estimateDate : (prev as any).estimateDate;
    if (asked != null && asked !== '') {
      if (typeof asked !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(asked) || isNaN(+new Date(asked))) throw fail.bad('The estimate date is not a valid date.');
      if (asked < made) throw fail.bad(`The estimate date cannot be before ${displayDate(made)}, the day it was made.`, 'For an earlier date, fill in the reference line and reference date instead.');
      content.estimateDate = asked === made ? null : asked;
    } else content.estimateDate = null;
    if (!ESTIMATE_TITLES.includes(content.title)) content.title = 'INTERNAL ESTIMATE';
    if (content.header) await this.notAStore(content.header, o?.billId ?? e.billId);
    const totals = contentTotals(content);
    const updated = await this.prisma.estimate.update({ where: { id }, data: { content: content as any, title: content.title, grandTotal: dec(totals.grandTotal) } });
    await this.audit.log(u, 'EDIT', 'Estimate', id, { grandTotal: e.grandTotal, content: prev }, { grandTotal: updated.grandTotal, content });
    if (body.saveHeaderAsDefault && content.header) {
      if (!isAdmin(u)) throw fail.forbidden('Only an admin can change the default estimate header.');
      const owner = o ?? (await this.prisma.bill.findUniqueOrThrow({ where: { id: e.billId! } }));
      const key = `estimateHeader:${owner.entityId}`;
      const before = await this.settings.get<any>(key, null);
      await this.settings.set(key, content.header);
      await this.audit.log(u, 'EDIT', 'Setting', key, before, content.header);
    }
    return { ok: true, updatedAt: updated.updatedAt, grandTotal: updated.grandTotal };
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
    if (hit) throw fail.bad(`The header cannot carry the name or GSTIN of the store ${hit}.`, 'An internal estimate is issued by your own organisation. Use its name, address and GSTIN.');
  }

  @Get('estimates/:id/preview')
  async preview(@CurrentUser() u: AuthUser, @Param('id') id: string, @Res() res: Response) {
    await this.load(u, id);
    const h = await estimateHtml(this.prisma, this.docs, id);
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

export async function estimateHtml(prisma: PrismaService, docs: DocumentsService, id: string) {
  const e = await prisma.estimate.findUniqueOrThrow({ where: { id } });
  const o = e.orderId ? await prisma.order.findUniqueOrThrow({ where: { id: e.orderId } }) : null;
  const b = !o && e.billId ? await prisma.bill.findUniqueOrThrow({ where: { id: e.billId } }) : null;
  const owner = (o ?? b)!;
  const [entity, district, site] = await Promise.all([
    prisma.entity.findUniqueOrThrow({ where: { id: owner.entityId } }),
    prisma.district.findUniqueOrThrow({ where: { id: owner.districtId } }),
    prisma.site.findUniqueOrThrow({ where: { id: owner.siteId } }),
  ]);
  const cfg = (await docs.templateFor(owner.entityId)).config;
  const c = e.content as unknown as EntityQuotationContent;
  // the header is typed by the user; no logo on estimates
  const h = c.header?.orgName || c.header?.address ? c.header : await defaultEstimateHeader(prisma, docs, new SettingsService(prisma as any), owner.entityId, owner.districtId);
  const lh = { orgName: h!.orgName || entity.name, trustLine: h!.trustLine, address: h!.address, phones: h!.phones, email: h!.email, gstin: h!.gstin, logoDataUrl: null };
  const totals = contentTotals(c);
  const orderNo = o?.number ? `${o.number}${o.revision ? `-R${o.revision}` : ''}` : null;
  const doc: RenderDoc = {
    kind: 'ESTIMATE',
    title: ESTIMATE_TITLES.includes(c.title) ? c.title : 'INTERNAL ESTIMATE',
    status: 'APPROVED',
    number: e.number,
    draftRef: e.number ?? '',
    docDate: estimateDateOf(e) as any,
    letterhead: lh,
    refs: [
      ['Site', c.siteName || site.name],
      ['District', district.name],
      ['Rates', ratesLabel(c)],
      ...(orderNo ? ([[`${o!.type} no.`, orderNo]] as [string, string][]) : []),
    ],
    party: { label: 'For', name: c.to?.name ?? site.name, address: c.to?.address },
    subject: c.subject,
    referenceText: c.referenceText,
    referenceDate: c.referenceDate,
    lines: c.lines ?? [],
    charges: c.charges ?? [],
    totals,
    amountInWords: c.amountInWords || totals.amountInWords,
    terms: c.terms ?? [],
    notes: c.notes,
    signatory: { label: c.signatory?.label || 'Prepared by', name: c.signatory?.name, designation: c.signatory?.designation, forName: lh.orgName },
    footer: cfg.footer,
    template: cfg,
  };
  const num = e.number ?? 'Estimate';
  return { html: renderDocumentHtml(doc), fileName: `Estimate-${num.replace(/[^\w-]+/g, '_')}.pdf`, footer: `Internal estimate ${num}` };
}

/** Header new estimates start with: the saved default for the organisation, else its letterhead details. */
export async function defaultEstimateHeader(prisma: PrismaService, docs: DocumentsService, settings: SettingsService, entityId: string, districtId: string) {
  const saved = estimateHeader(await settings.get<any>(`estimateHeader:${entityId}`, null));
  if (saved) return saved;
  const [entity, district] = await Promise.all([
    prisma.entity.findUniqueOrThrow({ where: { id: entityId } }),
    prisma.district.findUniqueOrThrow({ where: { id: districtId } }),
  ]);
  const lh = await docs.letterhead(entity, (await docs.templateFor(entityId)).config, district);
  return { orgName: lh.orgName, trustLine: lh.trustLine ?? null, address: lh.address ?? null, phones: lh.phones ?? null, email: lh.email ?? null, gstin: lh.gstin ?? null };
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
    title: title === 'RATE STATEMENT' ? 'RATE STATEMENT' : 'INTERNAL ESTIMATE',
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
