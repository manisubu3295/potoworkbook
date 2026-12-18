import { Prisma } from '@prisma/client';
import { chargeRate, OrderContent, principalRate, round2 } from '@pow/core';
import { contentTotals, dec } from '../documents/documents.service';

type Tx = Prisma.TransactionClient;

/**
 * Workbook (inward register) entries for an approved order: one row per item line, and one row per charge
 * (transport, labour, loading and the like). GST is split from the order's own totals: each rate group's tax is
 * shared by the lines and taxable charges of that rate, in proportion to their amounts, so the rows add up to
 * the order exactly. Charges not subject to GST get a row with no tax.
 */
export function workbookRows(order: { id: string; billId: string | null; entityId: string; districtId: string; siteId: string; vendorId: string | null; number: string | null; revision: number }, c: OrderContent, date: Date, billNo?: string | null) {
  const t = contentTotals(c);
  const lines = c.lines ?? [];
  const charges = (c.charges ?? []).filter((ch) => ch.amount);
  const main = principalRate(lines, t.lineAmounts);
  type Part = { amount: number; rate: number | null };
  const parts: Part[] = [
    ...lines.map((l, i) => ({ amount: t.lineAmounts[i] ?? 0, rate: l.gstRate ?? 0 })),
    ...charges.map((ch) => ({ amount: ch.amount, rate: ch.taxable ? chargeRate(ch, main) : null })),
  ];
  // GST per part: pro rata within its rate group; the last part of a group takes the rounding difference
  const gst = parts.map(() => 0);
  for (const row of t.taxRows) {
    const idx = parts.map((p, k) => (p.rate === row.rate ? k : -1)).filter((k) => k >= 0);
    const base = idx.reduce((a, k) => a + parts[k].amount, 0);
    const tax = row.cgst + row.sgst + row.igst;
    let given = 0;
    idx.forEach((k, n) => {
      gst[k] = n === idx.length - 1 ? round2(tax - given) : base ? round2((tax * parts[k].amount) / base) : 0;
      given = round2(given + gst[k]);
    });
  }
  const common = {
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
  };
  const itemRows = lines.map((l, i) => {
    const taxable = parts[i].amount;
    return {
      ...common,
      ...(l.billRef ? { billNo: l.billRef } : {}),
      item: l.description || '(no description)',
      hsn: l.hsn ?? null,
      unit: l.unit ?? null,
      qty: l.qty != null ? new Prisma.Decimal(l.qty) : null,
      rate: l.rate != null ? new Prisma.Decimal(l.rate) : null,
      gstRate: l.gstRate != null ? new Prisma.Decimal(l.gstRate) : null,
      taxable: dec(taxable),
      gstAmount: dec(gst[i]),
      total: dec(taxable + gst[i]),
      category: l.kind && l.kind !== 'ITEM' ? l.kind.replace('_', ' ').toLowerCase() : null,
    };
  });
  const chargeRows = charges.map((ch, n) => {
    const k = lines.length + n;
    return {
      ...common,
      item: ch.label || 'Charges',
      hsn: null,
      unit: null,
      qty: null,
      rate: null,
      gstRate: parts[k].rate != null ? new Prisma.Decimal(parts[k].rate!) : null,
      taxable: dec(ch.amount),
      gstAmount: dec(gst[k]),
      total: dec(ch.amount + gst[k]),
      category: 'charges',
    };
  });
  return [...itemRows, ...chargeRows];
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

/**
 * An approved order was edited (items, amounts or dates): its workbook rows are rebuilt from the order as it now
 * stands, so the register and the purchase file always match the order. Category and remarks typed on a row are
 * kept when the row at the same position is still the same item. The audit log keeps the history.
 */
export async function replaceWorkbook(
  tx: Tx,
  order: Parameters<typeof workbookRows>[0],
  c: OrderContent,
  date: Date,
  billNo?: string | null,
) {
  const old = await tx.workbookEntry.findMany({ where: { orderId: order.id, isAdjustment: false, revision: order.revision }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  const rows = workbookRows(order, c, date, billNo).map((r, i) => {
    const was = old[i];
    if (!was || was.item !== r.item) return r;
    return { ...r, category: was.category ?? r.category, remarks: was.remarks ?? null };
  });
  await tx.workbookEntry.deleteMany({ where: { orderId: order.id } });
  if (rows.length) await tx.workbookEntry.createMany({ data: rows });
  return rows.length;
}
