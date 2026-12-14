import { amountMismatches, displayDate, toLocalIso, uniformMarkup } from '@pow/core';
import { PrismaService } from '../common/prisma.service';
import { DocumentsService } from '../documents/documents.service';
import { ComparisonRow, renderComparisonHtml } from '../documents/render';
import { estimateDateOf } from '../purchase-file/estimate.controller';

/** Warnings shown on a vendor quotation and on the comparison statement. */
export function vendorFlags(q: { data: any }, list: { data: any }) {
  const flags: string[] = [];
  const ql = q.data?.lines ?? [];
  const bl = list.data?.lines ?? [];
  const m = uniformMarkup(ql, bl);
  if (m) {
    const pct = Math.round((m.factor - 1) * 10000) / 100;
    flags.push(`Every rate is exactly ${pct > 0 ? pct + '% above' : -pct + '% below'} the items-list rate (${m.matched} lines). Check that this quotation is genuine.`);
  }
  const mm = amountMismatches(ql);
  if (mm.length) flags.push(`Printed amount does not equal qty × rate on ${mm.length} line${mm.length > 1 ? 's' : ''}.`);
  return flags;
}

/**
 * Rate comparison statement of all quotation records attached to a purchase.
 * Returns null when fewer than two quotations exist.
 */
export async function buildComparison(prisma: PrismaService, docs: DocumentsService, billId: string) {
  const b = await prisma.bill.findUniqueOrThrow({ where: { id: billId } });
  const [vendorQ, entityQ, estimates, quotationFiles, site, entity, district, order] = await Promise.all([
    prisma.bill.findMany({ where: { forBillId: billId, kind: 'QUOTATION' }, orderBy: { createdAt: 'asc' } }),
    prisma.quotation.findUnique({ where: { billId } }),
    prisma.estimate.findMany({ where: { OR: [{ billId }, ...(b.orderId ? [{ orderId: b.orderId }] : [])] }, orderBy: { createdAt: 'asc' } }),
    prisma.sourceFile.findMany({ where: { forBillId: billId, kind: 'QUOTATION' }, select: { id: true, originalName: true, status: true }, orderBy: { createdAt: 'asc' } }),
    prisma.site.findUniqueOrThrow({ where: { id: b.siteId } }),
    prisma.entity.findUniqueOrThrow({ where: { id: b.entityId } }),
    prisma.district.findUnique({ where: { id: b.districtId } }),
    prisma.order.findFirst({ where: { billId, status: { not: 'CANCELLED' } }, orderBy: { createdAt: 'desc' } }),
  ]);
  const rows: ComparisonRow[] = vendorQ.map((q) => ({
    source: q.fileId === b.fileId ? 'App quotation' : 'Uploaded quotation',
    party: q.vendorName ?? 'Quotation',
    gstin: q.vendorGstin,
    number: q.billNo,
    date: q.billDate ? toLocalIso(q.billDate) : null,
    amount: q.grandTotal == null ? null : Number(q.grandTotal),
    flags: vendorFlags(q as any, b as any),
    statusLabel: q.status === 'REVIEWED' || q.status === 'PO_CREATED' ? undefined : 'NEEDS REVIEW',
    lines: (q.data as any)?.lines ?? [],
  }));
  if (entityQ) {
    const issuer = await prisma.entity.findUniqueOrThrow({ where: { id: entityQ.issuerEntityId } });
    rows.push({ source: 'App quotation', party: issuer.name, gstin: issuer.gstin, number: entityQ.number, date: toLocalIso(entityQ.docDate), amount: Number(entityQ.grandTotal), flags: [], lines: (entityQ.content as any)?.lines ?? [], statusLabel: entityQ.status === 'CANCELLED' ? 'CANCELLED' : undefined });
  }
  for (const estimate of estimates) {
    const content = estimate.content as any;
    rows.push({ source: 'App quotation', party: content?.sourceShop?.name || content?.header?.orgName || 'Quotation', number: estimate.number, date: estimateDateOf(estimate), amount: Number(estimate.grandTotal), flags: [], lines: content?.lines ?? [] });
  }
  for (const file of quotationFiles) {
    if (!vendorQ.some((quotation) => quotation.fileId === file.id)) rows.push({ source: 'Uploaded quotation', party: file.originalName, amount: null, flags: [], statusLabel: file.status === 'FAILED' ? 'READ FAILED' : file.status === 'DONE' ? 'NO EXTRACTED DATA' : 'PROCESSING' });
  }
  if (rows.length < 2) return null;
  const tpl = await docs.templateFor(entity.id);
  const lh = await docs.letterhead(entity, tpl.config, district);
  const oc = (order?.content ?? {}) as any;
  const items = (((b.data as any)?.lines ?? []) as any[])
    .filter((l) => String(l.description ?? '').trim())
    .map((l) => ({ description: String(l.description), qty: l.qty ?? null, unit: l.unit ?? null }));
  const latestQuotationDate = rows.map((row) => row.date).filter((date): date is string => Boolean(date)).sort().at(-1);
  const comparisonDate = latestQuotationDate && /^\d{4}-\d{2}-\d{2}$/.test(latestQuotationDate)
    ? new Date(`${latestQuotationDate}T12:00:00.000Z`)
    : new Date();
  if (latestQuotationDate && /^\d{4}-\d{2}-\d{2}$/.test(latestQuotationDate)) comparisonDate.setUTCDate(comparisonDate.getUTCDate() + 2);
  const html = renderComparisonHtml({
    letterhead: lh,
    heading: `${lh.orgName} - ${site.name}`,
    indentNo: oc.indentNo ?? null,
    indentDate: oc.indentDate ?? null,
    department: oc.department ?? 'GENERAL',
    items,
    rows,
    order: order?.number ? { number: order.number, date: toLocalIso(order.docDate), type: order.type } : null,
    preparedOn: comparisonDate,
    template: tpl.config,
  });
  return { html, rows, siteName: site.name };
}
