'use client';
import clsx from 'clsx';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import useSWR from 'swr';
import { displayDate } from '@pow/core';
import { fetcher } from '@/lib/api';
import { EmptyState, ListSkeleton, Money, StatusBadge } from '@/components/ui';

export interface OrderRow {
  id: string;
  type: 'PO' | 'WO';
  status: string;
  number: string | null;
  revision: number;
  draftRef: string;
  vendorName: string | null;
  site: string;
  grandTotal: string;
  docDate: string;
  lineCount: number;
}
interface Page {
  total: number;
  page: number;
  pageSize: number;
  rows: OrderRow[];
}

const fmt = (d: string) => displayDate(d);

/** Searchable, paged list of orders; used by Orders (S9) and Approvals (S10). */
export function OrderList({ base, empty }: { base: Record<string, string>; empty: { title: string; body: string } }) {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [type, setType] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  useEffect(() => {
    const h = setTimeout(() => (setDebounced(q.trim()), setPage(1)), 300);
    return () => clearTimeout(h);
  }, [q]);
  const params = new URLSearchParams({ ...base, ...(type ? { type } : {}), ...(debounced ? { q: debounced } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}), page: String(page) });
  const { data, isLoading } = useSWR<Page>(`/orders?${params}`, fetcher, { keepPreviousData: true, refreshInterval: 30_000 });
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <label className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" />
          <input className="input pl-9" placeholder="Number, DRAFT-12 or vendor" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search orders" />
        </label>
        <div role="radiogroup" aria-label="Type" className="flex rounded-lg bg-navy-50/70 p-1 text-sm">
          {[
            ['', 'All'],
            ['PO', 'PO'],
            ['WO', 'WO'],
          ].map(([k, l]) => (
            <button key={k} role="radio" aria-checked={type === k} onClick={() => (setType(k), setPage(1))} className={clsx('min-h-[36px] rounded-md px-3', type === k ? 'bg-white font-semibold text-navy-800 shadow-card' : 'text-ink-muted')}>
              {l}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2 text-sm">
          <label className="flex items-center gap-1.5">
            <span className="text-ink-muted">From</span>
            <input type="date" className="input w-auto" value={from} max={to || undefined} onChange={(e) => (setFrom(e.target.value), setPage(1))} aria-label="Orders from date" />
          </label>
          <label className="flex items-center gap-1.5">
            <span className="text-ink-muted">To</span>
            <input type="date" className="input w-auto" value={to} min={from || undefined} onChange={(e) => (setTo(e.target.value), setPage(1))} aria-label="Orders to date" />
          </label>
          {(from || to) && (
            <button className="min-h-[36px] rounded-md px-2 text-navy-700 hover:underline" onClick={() => (setFrom(''), setTo(''), setPage(1))}>
              Clear dates
            </button>
          )}
        </div>
      </div>
      {isLoading && !data ? (
        <ListSkeleton />
      ) : !data?.rows.length ? (
        <EmptyState title={debounced ? `Nothing matches “${debounced}”` : empty.title} body={debounced ? 'Try part of the number or the vendor name.' : empty.body} />
      ) : (
        <ul className="card divide-y divide-line">
          {data.rows.map((o) => (
            <li key={o.id}>
              <Link href={`/orders/${o.id}`} className="flex min-h-[68px] items-center gap-3 px-4 py-2.5 hover:bg-navy-50/50">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-navy-50 text-xs font-bold text-navy-700">{o.type}</span>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium tabular-nums">{o.number ? `${o.number}${o.revision ? `-R${o.revision}` : ''}` : o.draftRef}</p>
                  <p className="truncate text-xs text-ink-muted">
                    {o.vendorName || 'Vendor not filled in'} · {o.site} · {fmt(o.docDate)}
                  </p>
                </div>
                <div className="flex flex-col items-end gap-1">
                  <Money value={o.grandTotal} className="text-sm" />
                  <StatusBadge status={o.status} />
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {pages > 1 && (
        <div className="flex items-center justify-center gap-3 text-sm">
          <button className="btn-ghost" disabled={page <= 1} onClick={() => setPage(page - 1)} aria-label="Previous page">
            <ChevronLeft className="h-4 w-4" />
          </button>
          <span>
            Page {page} of {pages}
          </span>
          <button className="btn-ghost" disabled={page >= pages} onClick={() => setPage(page + 1)} aria-label="Next page">
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      )}
    </div>
  );
}
