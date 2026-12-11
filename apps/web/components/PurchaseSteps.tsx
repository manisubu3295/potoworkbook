'use client';
import clsx from 'clsx';
import { BookOpen, Boxes, CheckCircle2, ChevronRight, Circle, FileDown, FileText, ScrollText, Stamp } from 'lucide-react';
import Link from 'next/link';
import useSWR from 'swr';
import { displayDate } from '@pow/core';
import { fetcher } from '@/lib/api';
import { Money, Skeleton } from '@/components/ui';

interface Overview {
  bill: { id: string; status: string; billNo: string | null; billDate: string | null; vendorName: string | null; grandTotal: string | null; orderType: 'PO' | 'WO' | null; fileName: string | null };
  estimates: { id: string; number: string | null; grandTotal: string }[];
  storeQuotations: number;
  ownQuotation: number;
  order: { id: string; type: string; status: string; number: string | null; draftRef: string; grandTotal: string; docDate: string } | null;
  workbook: { rows: number; total: number };
  stock: { items: number; siteId: string };
}

const ORDER_STATUS: Record<string, string> = { DRAFT: 'Draft', PENDING_APPROVAL: 'Waiting for approval', APPROVED: 'Approved', CANCELLED: 'Cancelled' };

/** Everything about one bill in one list: bill → quotation → PO/WO → workbook → stock. Each row opens its page. */
export function PurchaseSteps({ billId, quotationAnchor = '#est-h' }: { billId: string; quotationAnchor?: string }) {
  const { data } = useSWR<Overview>(`/purchases/${billId}/overview`, fetcher);
  if (!data) return <Skeleton className="mt-3 h-56" />;
  const b = data.bill;
  const o = data.order;
  const word = (o?.type ?? b.orderType) === 'WO' ? 'Work Order' : 'Purchase Order';
  const checked = b.status === 'REVIEWED' || b.status === 'PO_CREATED';
  const quotes = data.estimates.length + data.storeQuotations + data.ownQuotation;
  const approved = o?.status === 'APPROVED';

  const steps: { icon: typeof FileText; title: string; done: boolean; detail: React.ReactNode; href?: string; pdf?: string }[] = [
    {
      icon: FileText,
      title: 'Bill',
      done: checked,
      detail: (
        <>
          {b.fileName ? <span className="block truncate">{b.fileName}</span> : null}
          {[b.vendorName, b.billNo && `Bill ${b.billNo}`, b.billDate && displayDate(b.billDate)].filter(Boolean).join(' · ') || 'Not read yet'}
          {!checked && <span className="text-attention"> · needs checking</span>}
        </>
      ),
      href: `/bills/${b.id}`,
    },
    {
      icon: ScrollText,
      title: 'Quotation',
      done: quotes > 0,
      detail: quotes ? [data.estimates.length && `${data.estimates.length} made here`, data.storeQuotations && `${data.storeQuotations} from stores`, data.ownQuotation && 'own organisation'].filter(Boolean).join(' · ') : 'None yet',
      href: quotationAnchor,
    },
    {
      icon: Stamp,
      title: word,
      done: approved,
      detail: o ? (
        <>
          <b className="text-ink">{o.number ?? o.draftRef}</b> · {ORDER_STATUS[o.status] ?? o.status} · {displayDate(o.docDate)}
        </>
      ) : (
        'Not made yet'
      ),
      href: o ? `/orders/${o.id}` : undefined,
      pdf: o ? `/api/orders/${o.id}/pdf` : undefined,
    },
    {
      icon: BookOpen,
      title: 'Workbook',
      done: data.workbook.rows > 0,
      detail: data.workbook.rows ? (
        <>
          {data.workbook.rows} row(s) · <Money value={data.workbook.total} />
        </>
      ) : approved ? (
        'No rows'
      ) : (
        'Filled when the order is approved'
      ),
      href: o && data.workbook.rows ? `/workbook?orderId=${o.id}` : undefined,
    },
    {
      icon: Boxes,
      title: 'Stock received',
      done: data.stock.items > 0,
      detail: data.stock.items ? `${data.stock.items} item(s) added to the site's stock` : approved ? 'No items with a quantity' : 'Added when the order is approved',
      href: data.stock.items ? `/stock?site=${data.stock.siteId}` : undefined,
    },
  ];

  return (
    <section className="card mt-3 overflow-hidden" aria-label="This bill, step by step">
      <ol className="divide-y divide-line">
        {steps.map((s, i) => {
          const Icon = s.icon;
          const body = (
            <>
              <span className={clsx('grid h-9 w-9 shrink-0 place-items-center rounded-full', s.done ? 'bg-ok-bg text-ok' : 'bg-navy-50 text-ink-muted')}>
                <Icon className="h-4 w-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5 font-medium">
                  {i + 1}. {s.title}
                  {s.done ? <CheckCircle2 className="h-4 w-4 text-ok" aria-label="done" /> : <Circle className="h-3.5 w-3.5 text-ink-faint" aria-label="not done" />}
                </span>
                <span className="block text-sm text-ink-muted">{s.detail}</span>
              </span>
              {s.href && <ChevronRight className="h-5 w-5 shrink-0 text-ink-faint" />}
            </>
          );
          return (
            <li key={s.title} className="flex items-center">
              {s.href ? (
                <Link href={s.href} className="flex min-h-[64px] min-w-0 flex-1 items-center gap-3 px-4 py-2 hover:bg-navy-50/50">
                  {body}
                </Link>
              ) : (
                <div className="flex min-h-[64px] min-w-0 flex-1 items-center gap-3 px-4 py-2">{body}</div>
              )}
              {s.pdf && (
                <a href={s.pdf} target="_blank" rel="noreferrer" aria-label={`${s.title} PDF`} className="mr-2 grid h-11 w-11 place-items-center rounded-lg text-navy-700 hover:bg-navy-50">
                  <FileDown className="h-5 w-5" />
                </a>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
