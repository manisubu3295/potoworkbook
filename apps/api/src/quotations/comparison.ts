import { amountMismatches, displayDate, toLocalIso, uniformMarkup } from '@pow/core';
import { PrismaService } from '../common/prisma.service';
import { DocumentsService } from '../documents/documents.service';
import { ComparisonRow, renderComparisonHtml } from '../documents/render';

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
 * Comparison statement of the quotations attached to a purchase: reviewed vendor quotations as received,
 * plus the issued quotation of the client's own organisation. Amounts are only ever read, never generated.
 * Returns null when fewer than two quotations exist.
 */
export async function buildComparison(prisma: PrismaService, docs: DocumentsService, billId: string) {
  const b = await prisma.bill.findUniqueOrThrow({ where: { id: billId } });
  const [vendorQ, entityQ, site, entity, district] = await Promise.all([
    prisma.bill.findMany({ where: { forBillId: billId, kind: 'QUOTATION', status: { in: ['REVIEWED', 'PO_CREATED'] } } }),
    prisma.quotation.findFirst({ where: { billId, status: 'ISSUED' } }),
    prisma.site.findUniqueOrThrow({ where: { id: b.siteId } }),
    prisma.entity.findUniqueOrThrow({ where: { id: b.entityId } }),
    prisma.district.findUnique({ where: { id: b.districtId } }),
  ]);
  const rows: ComparisonRow[] = vendorQ.map((q) => ({
    source: 'Store quotation (received)',
    party: q.vendorName ?? 'Store',
    gstin: q.vendorGstin,
    number: q.billNo,
    date: q.billDate ? toLocalIso(q.billDate) : null,
    amount: Number(q.grandTotal ?? 0),
    flags: vendorFlags(q as any, b as any),
  }));
  if (entityQ) {
    const issuer = await prisma.entity.findUniqueOrThrow({ where: { id: entityQ.issuerEntityId } });
    rows.push({ source: 'Quotation from own organisation', party: issuer.name, gstin: issuer.gstin, number: entityQ.number, date: toLocalIso(entityQ.docDate), amount: Number(entityQ.grandTotal), flags: [] });
  }
  if (rows.length < 2) return null;
  rows.sort((a, z) => a.amount - z.amount);
  const tpl = await docs.templateFor(entity.id);
  const lh = await docs.letterhead(entity, tpl.config, district);
  const html = renderComparisonHtml({
    letterhead: lh,
    title: 'COMPARISON STATEMENT OF QUOTATIONS',
    purchase: [
      ['Site', site.name],
      ['Items list', `${b.vendorName ?? ''}${b.billNo ? ` · no. ${b.billNo}` : ''}${b.billDate ? ` dated ${displayDate(b.billDate)}` : ''}`],
    ],
    rows,
    createdAt: b.billDate ? new Date(new Date(b.billDate).getTime() - 3 * 24 * 60 * 60 * 1000) : new Date(),
    template: tpl.config,
  });
  return { html, rows, siteName: site.name };
}
