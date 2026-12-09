import { Prisma } from '@prisma/client';
import { OrderContent, round2 } from '@pow/core';
import { contentTotals, dec } from '../documents/documents.service';

type Tx = Prisma.TransactionClient;

/**
 * Workbook (inward register) entries for an approved order: one row per line.
 * Taxable and GST are split per line from the order's own totals (GST by rate group, pro rata).
 */
export function workbookRows(order: { id: string; billId: string | null; entityId: string; districtId: string; siteId: string; vendorId: string | null; number: string | null; revision: number }, c: OrderContent, date: Date, billNo?: string | null) {
  const t = contentTotals(c);
  return (c.lines ?? []).map((l, i) => {
    const taxable = t.lineAmounts[i] ?? 0;
    const row = t.taxRows.find((r) => r.rate === (l.gstRate ?? -1));
    const groupLines = c.lines.map((x, j) => ((x.gstRate ?? -1) === (l.gstRate ?? -1) ? t.lineAmounts[j] : 0)).reduce((a, b) => a + b, 0);
    const groupTax = row ? row.cgst + row.sgst + row.igst : 0;
    const gst = groupLines ? round2((groupTax * taxable) / groupLines) : 0;
    return {
      orderId: order.id,
      billId: order.billId,
      revision: order.revision,
      date,
      entityId: order.entityId,
      districtId: order.districtId,
      siteId: order.siteId,
      vendorId: order.vendorId,
      vendorName: c.vendor?.name ?? null,
      billNo: billNo ?? c.bill?.no ?? null,
      poNumber: order.number ?? '',
      item: l.description || '(no description)',
      hsn: l.hsn ?? null,
      unit: l.unit ?? null,
      qty: l.qty != null ? new Prisma.Decimal(l.qty) : null,
      rate: l.rate != null ? new Prisma.Decimal(l.rate) : null,
      gstRate: l.gstRate != null ? new Prisma.Decimal(l.gstRate) : null,
      taxable: dec(taxable),
      gstAmount: dec(gst),
      total: dec(taxable + gst),
      category: l.kind && l.kind !== 'ITEM' ? l.kind.replace('_', ' ').toLowerCase() : null,
    };
  });
}

/** Reverse every current (non-reversed) row of an order with adjusting entries. History is kept. */
export async function reverseWorkbook(tx: Tx, orderId: string, reason: string) {
  const rows = await tx.workbookEntry.findMany({ where: { orderId } });
  // net per (revision, item, line position) — reverse only rows whose revision is still standing
  const standing = new Map<number, number>();
  for (const r of rows) standing.set(r.revision, (standing.get(r.revision) ?? 0) + (r.isAdjustment ? -1 : 1));
  const toReverse = rows.filter((r) => !r.isAdjustment && (standing.get(r.revision) ?? 0) > 0);
  if (!toReverse.length) return 0;
  await tx.workbookEntry.createMany({
    data: toReverse.map(({ id: _id, createdAt: _c, updatedAt: _u, ...r }) => ({
      ...r,
      isAdjustment: true,
      qty: r.qty ? r.qty.negated() : null,
      taxable: r.taxable.negated(),
      gstAmount: r.gstAmount.negated(),
      total: r.total.negated(),
      remarks: reason.slice(0, 300),
    })),
  });
  return toReverse.length;
}
