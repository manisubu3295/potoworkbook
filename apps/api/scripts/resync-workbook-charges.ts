/**
 * One-off: approved orders whose workbook rows were made before charges (transport, labour…) got their own
 * rows. For each such order the current rows are reversed with adjusting entries (history kept) and new rows
 * are made, charges included. Category and remarks typed on the old rows are carried over by item name.
 *
 *   npx ts-node scripts/resync-workbook-charges.ts          # show what would change
 *   npx ts-node scripts/resync-workbook-charges.ts --apply  # do it
 */
import { PrismaClient } from '@prisma/client';
import { OrderContent } from '@pow/core';
import { reverseWorkbook, workbookRows } from '../src/orders/workbook-sync';

const REASON = 'Re-sync: transport, labour and other charges now have their own workbook rows';

async function main() {
  const apply = process.argv.includes('--apply');
  const prisma = new PrismaClient();
  const admin = await prisma.user.findFirst({ where: { role: 'SUPER_ADMIN' }, orderBy: { createdAt: 'asc' } });
  const orders = await prisma.order.findMany({ where: { status: 'APPROVED' } });
  let changed = 0;
  for (const o of orders) {
    const c = o.content as unknown as OrderContent;
    if (!(c.charges ?? []).some((ch) => ch.amount)) continue;
    const rows = await prisma.workbookEntry.findMany({ where: { orderId: o.id, revision: o.revision } });
    const standingCharges = rows.filter((r) => r.category === 'charges').reduce((n, r) => n + (r.isAdjustment ? -1 : 1), 0);
    if (standingCharges > 0) continue;
    changed++;
    console.log(`${o.number}${o.revision ? `-R${o.revision}` : ''}: ${(c.charges ?? []).filter((ch) => ch.amount).map((ch) => ch.label).join(', ')}`);
    if (!apply) continue;
    const kept = new Map(rows.filter((r) => !r.isAdjustment).map((r) => [r.item, { category: r.category, remarks: r.remarks }]));
    await prisma.$transaction(async (tx) => {
      await reverseWorkbook(tx, o.id, REASON);
      const bill = o.billId ? await tx.bill.findUnique({ where: { id: o.billId }, select: { billNo: true } }) : null;
      const fresh = workbookRows(o, c, o.billDate ?? o.docDate, bill?.billNo).map((r) => {
        const k = kept.get(r.item);
        return k ? { ...r, category: k.category ?? r.category, remarks: k.remarks } : r;
      });
      await tx.workbookEntry.createMany({ data: fresh });
      if (admin) await tx.auditLog.create({ data: { userId: admin.id, action: 'WORKBOOK_RESYNC', entityType: 'Order', entityId: o.id, newValue: { reason: REASON, rows: fresh.length } as any } });
    });
  }
  console.log(`${changed} order(s) ${apply ? 're-synced' : 'would be re-synced (run with --apply)'}.`);
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
