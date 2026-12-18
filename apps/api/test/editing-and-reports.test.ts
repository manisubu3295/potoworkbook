import { fileSections } from '../src/documents/sanitize';
import { replaceWorkbook } from '../src/orders/workbook-sync';
import { arrangeSections } from '../src/purchase-file/purchase-file.service';

const order = { id: 'o1', billId: null, entityId: 'e', districtId: 'd', siteId: 's', vendorId: null, number: 'AVKK/01/26-27', revision: 0 };
const content = (lines: { description: string; qty: number; rate: number }[]): any => ({
  vendor: { name: 'Shop' },
  supplyType: 'INTRA',
  lines: lines.map((l) => ({ ...l, unit: 'NOS', gstRate: 18 })),
  charges: [],
});

/** A stand-in for the transaction: keeps the workbook rows of one order in memory. */
function fakeTx(rows: any[]) {
  return {
    rows,
    workbookEntry: {
      findMany: async ({ where }: any) => rows.filter((r) => r.orderId === where.orderId && r.isAdjustment === where.isAdjustment && r.revision === where.revision),
      deleteMany: async ({ where }: any) => {
        for (let i = rows.length - 1; i >= 0; i--) if (rows[i].orderId === where.orderId) rows.splice(i, 1);
      },
      createMany: async ({ data }: any) => {
        rows.push(...data.map((d: any) => ({ isAdjustment: false, remarks: null, ...d })));
      },
    },
  };
}

describe('editing an approved order rebuilds its workbook rows', () => {
  it('follows the new items and their order, with no adjusting rows left behind', async () => {
    const tx = fakeTx([
      { orderId: 'o1', revision: 0, isAdjustment: false, item: 'Cement', category: null, remarks: 'for slab' },
      { orderId: 'o1', revision: 0, isAdjustment: false, item: 'Sand', category: 'aggregates', remarks: null },
      { orderId: 'o2', revision: 0, isAdjustment: false, item: 'Other order', category: null, remarks: null },
    ]);
    const n = await replaceWorkbook(tx as any, order, content([{ description: 'Cement', qty: 10, rate: 400 }, { description: 'Steel', qty: 2, rate: 6000 }]), new Date('2026-12-10'));
    expect(n).toBe(2);
    const mine = tx.rows.filter((r) => r.orderId === 'o1');
    expect(mine.map((r) => r.item)).toEqual(['Cement', 'Steel']);
    expect(mine.every((r) => !r.isAdjustment)).toBe(true);
    // remarks typed on a row stay while the row is still the same item; a new item starts clean
    expect(mine[0].remarks).toBe('for slab');
    expect(mine[1].remarks).toBeNull();
    // other orders are untouched
    expect(tx.rows.some((r) => r.orderId === 'o2')).toBe(true);
  });
});

describe('purchase-file sections', () => {
  const built = [
    { key: 'estimate' as const, title: 'Quotation' },
    { key: 'indent' as const, title: 'Indent' },
    { key: 'order' as const, title: 'PO' },
    { key: 'bill' as const, title: 'Bill' },
    { key: 'workbook' as const, title: 'Workbook' },
  ];

  it('keeps the usual order when nothing is chosen', () => {
    expect(arrangeSections(built, null).map((s) => s.title)).toEqual(['Quotation', 'Indent', 'PO', 'Bill', 'Workbook']);
  });

  it('follows the chosen order and leaves hidden sections out', () => {
    const chosen = fileSections([
      { key: 'order', show: true },
      { key: 'bill', show: true },
      { key: 'estimate', show: false },
      { key: 'workbook', show: true },
    ]);
    // indent was not in the list: added at the end, shown
    expect(arrangeSections(built, chosen).map((s) => s.title)).toEqual(['PO', 'Bill', 'Workbook', 'Indent']);
  });

  it('keeps several store quotations together, in their own order', () => {
    const many = [
      { key: 'storeQuotations' as const, title: 'Store quotation 1' },
      { key: 'order' as const, title: 'PO' },
      { key: 'storeQuotations' as const, title: 'Store quotation 2' },
    ];
    const chosen = fileSections([{ key: 'order', show: true }, { key: 'storeQuotations', show: true }]);
    expect(arrangeSections(many, chosen).map((s) => s.title)).toEqual(['PO', 'Store quotation 1', 'Store quotation 2']);
  });

  it('stores only known sections, each once', () => {
    const s = fileSections([{ key: 'bill', show: false }, { key: 'bill', show: true }, { key: 'hack' }, 'x'])!;
    expect(s[0]).toEqual({ key: 'bill', show: false });
    expect(s.filter((x) => x.key === 'bill')).toHaveLength(1);
    expect(s.some((x) => (x.key as string) === 'hack')).toBe(false);
    expect(fileSections(null)).toBeNull();
  });
});
