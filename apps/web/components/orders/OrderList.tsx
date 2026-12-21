'use client';
import clsx from 'clsx';
import { ChevronLeft, ChevronRight, Download, FileDown, FileSpreadsheet, Search } from 'lucide-react';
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

const menuItem = 'flex min-h-[44px] items-center gap-2 px-4 text-sm hover:bg-navy-50';

/** The downloads of one order: the reports (quotation, bill, order, workbook) as PDF or Excel, and the full file. */
function RowDownloads({ o }: { o: OrderRow }) {
  return (
    <details className="relative shrink-0" onClick={(e) => e.stopPropagation()}>
      <summary className="grid h-11 w-11 cursor-pointer list-none place-items-center rounded-lg text-navy-700 hover:bg-navy-50" aria-label={`Download the reports of ${o.number ?? o.draftRef}`}>
        <Download className="h-5 w-5" />
      </summary>
      <div className="absolute right-0 z-20 mt-1 w-64 overflow-hidden rounded-xl border border-line bg-white shadow-lift">
        <p className="px-4 pt-3 text-xs text-ink-muted">Quotation, bill, {o.type === 'WO' ? 'work order' : 'purchase order'} and workbook</p>
        <a href={`/api/orders/${o.id}/purchase-file.pdf`} target="_blank" rel="noreferrer" className={menuItem}>
          <FileDown className="h-4 w-4" /> PDF
        </a>
        <a href={`/api/orders/${o.id}/reports.xlsx`} className={menuItem}>
          <FileSpreadsheet className="h-4 w-4" /> Excel
        </a>
      </div>
    </details>
  );
}

/** Searchable, paged list of orders; used by Orders (S9) and Approvals (S10). */
export function OrderList({ base, empty }: { base: Record<string, string>; empty: { title: string; body: string } }) {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [type, setType] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [sort, setSort] = useState<'' | 'date-asc' | 'date-desc'>('');
  const [page, setPage] = useState(1);
  useEffect(() => {
    const h = setTimeout(() => (setDebounced(q.trim()), setPage(1)), 300);
    return () => clearTimeout(h);
  }, [q]);
  const params = new URLSearchParams({ ...base, ...(type ? { type } : {}), ...(debounced ? { q: debounced } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}), ...(sort ? { sort } : {}), page: String(page) });
  const { data, isLoading } = useSWR<Page>(`/orders?${params}`, fetcher, { keepPreviousData: true, refreshInterval: 30_000 });
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const all = new URLSearchParams({
    ...(base.fy ? { fy: base.fy } : {}),
    ...(base.siteId ? { siteId: base.siteId } : {}),
    ...(base.status === 'APPROVED' ? { status: 'APPROVED' } : {}),
    ...(type ? { type } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  });
  return (
    <div className="space-y-3">
      {!!data?.total && (!base.status || base.status === 'APPROVED') && (
        <details className="relative w-fit">
          <summary className="btn-secondary min-h-[44px] cursor-pointer list-none">
            <Download className="h-4 w-4" /> Download all reports
          </summary>
          <div className="absolute left-0 z-20 mt-1 w-72 overflow-hidden rounded-xl border border-line bg-white shadow-lift">
            <p className="px-4 pt-3 text-xs text-ink-muted">Every order in this list (not cancelled), each with its quotation, bill and workbook. Up to 100 orders.</p>
            <a href={`/api/purchase-files/export.pdf?${all}`} target="_blank" rel="noreferrer" className={menuItem}>
              <FileDown className="h-4 w-4" /> PDF
            </a>
            <a href={`/api/purchase-files/export.xlsx?${all}`} className={menuItem}>
              <FileSpreadsheet className="h-4 w-4" /> Excel
            </a>
          </div>
        </details>
      )}
      <div className="flex flex-wrap gap-2">
        <label className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" />
          <input className="input pl-9" placeholder="Order number or shop" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search orders" />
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
        <div className="grid w-full grid-cols-2 items-center gap-2 text-sm sm:flex sm:w-auto">
          <label className="flex min-w-0 items-center gap-1.5">
            <span className="text-ink-muted">From</span>
            <input type="date" className="input w-full min-w-0 sm:w-auto" value={from} max={to || undefined} onChange={(e) => (setFrom(e.target.value), setPage(1))} aria-label="Orders from date" />
          </label>
          <label className="flex min-w-0 items-center gap-1.5">
            <span className="text-ink-muted">To</span>
            <input type="date" className="input w-full min-w-0 sm:w-auto" value={to} min={from || undefined} onChange={(e) => (setTo(e.target.value), setPage(1))} aria-label="Orders to date" />
          </label>
          {(from || to) && (
            <button className="col-span-2 min-h-[36px] justify-self-start rounded-md px-2 text-navy-700 hover:underline" onClick={() => (setFrom(''), setTo(''), setPage(1))}>
              Clear dates
            </button>
          )}
        </div>
        <select className="input w-full sm:w-auto" aria-label="Order by" value={sort} onChange={(e) => (setSort(e.target.value as typeof sort), setPage(1))}>
          <option value="">By order number</option>
          <option value="date-asc">Order date, oldest first</option>
          <option value="date-desc">Order date, newest first</option>
        </select>
      </div>
      {isLoading && !data ? (
        <ListSkeleton />
      ) : !data?.rows.length ? (
        <EmptyState title={debounced ? `Nothing matches “${debounced}”` : empty.title} body={debounced ? 'Try part of the number or the shop name.' : empty.body} />
      ) : (
        <ul className="card divide-y divide-line">
          {data.rows.map((o) => (
            <li key={o.id} className="flex items-center pr-2">
              <Link href={`/orders/${o.id}`} className="flex min-h-[68px] min-w-0 flex-1 items-center gap-3 px-4 py-2.5 hover:bg-navy-50/50">
                <span className="hidden h-9 w-9 shrink-0 place-items-center rounded-lg bg-navy-50 text-xs font-bold text-navy-700 sm:grid">{o.type}</span>
                <div className="min-w-0 flex-1">
                  <p className="whitespace-nowrap font-medium tabular-nums [@media(max-width:380px)]:text-[14px]">{o.number ? `${o.number}${o.revision ? `-R${o.revision}` : ''}` : o.draftRef}</p>
                  <p className="truncate text-xs text-ink-muted">
                    <span className="font-semibold text-navy-700 sm:hidden">{o.type} · </span>
                    {o.vendorName || 'Shop not filled in'} · {o.site} · {fmt(o.docDate)}
                  </p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  <Money value={o.grandTotal} className="text-sm" />
                  <StatusBadge status={o.status} />
                </div>
              </Link>
              <RowDownloads o={o} />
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
