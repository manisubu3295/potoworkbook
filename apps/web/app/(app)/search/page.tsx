'use client';
import { BookOpen, ClipboardList, FileText, MapPin, Search as SearchIcon, SlidersHorizontal } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import useSWR from 'swr';
import { displayDate } from '@pow/core';
import { fetcher } from '@/lib/api';
import { inr } from '@/components/review/model';
import { EmptyState, Field, NumberInput, Skeleton, StatusBadge } from '@/components/ui';

interface Result {
  q: string;
  orders: { id: string; type: string; status: string; number: string | null; draftRef: string; date: string; site: string; vendor: string; total: number; matchedLine: string | null }[];
  bills: { id: string; kind: string; status: string; billNo: string | null; billDate: string | null; vendorName: string | null; grandTotal: number | null; site: string; orderId: string | null; forBillId: string | null }[];
  items: { id: string; orderId: string; item: string; date: string; site: string; vendor: string | null; poNumber: string; qty: number | null; unit: string | null; rate: number | null; total: number }[];
  sites: { id: string; name: string }[];
}

export default function SearchPage() {
  return (
    <Suspense fallback={<Skeleton className="h-96" />}>
      <Search />
    </Suspense>
  );
}

/** Global search: PO number, store, bill number, GSTIN, site, item text, amount and date ranges. */
function Search() {
  const params = useSearchParams();
  const router = useRouter();
  const [text, setText] = useState(params.get('q') ?? '');
  const [more, setMore] = useState(!!(params.get('min') || params.get('max') || params.get('from') || params.get('to')));
  const [f, setF] = useState({ q: params.get('q') ?? '', min: params.get('min') ?? '', max: params.get('max') ?? '', from: params.get('from') ?? '', to: params.get('to') ?? '' });
  useEffect(() => {
    const t = setTimeout(() => setF((x) => (x.q === text.trim() ? x : { ...x, q: text.trim() })), 300);
    return () => clearTimeout(t);
  }, [text]);
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  useEffect(() => {
    router.replace(qs ? `/search?${qs}` : '/search');
  }, [qs]); // eslint-disable-line react-hooks/exhaustive-deps
  const { data, isLoading } = useSWR<Result>(qs ? `/search?${qs}` : null, fetcher, { keepPreviousData: true });
  const total = data ? data.orders.length + data.bills.length + data.items.length + data.sites.length : 0;

  return (
    <div className="mx-auto max-w-4xl pb-24">
      <h1 className="h-page">Search</h1>
      <div className="mt-3 flex gap-2">
        <label className="relative flex-1">
          <span className="sr-only">Search</span>
          <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-ink-faint" />
          <input className="input pl-10 text-base" autoFocus placeholder="PO number, store, bill no., GSTIN, site or item" value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <button aria-expanded={more} aria-label="More filters" onClick={() => setMore(!more)} className="btn-secondary min-h-[44px] px-3">
          <SlidersHorizontal className="h-4 w-4" />
        </button>
      </div>
      {more && (
        <section className="card mt-2 grid grid-cols-2 gap-3 p-4 sm:grid-cols-4" aria-label="More filters">
          <Field label="Amount from (₹)">
            <NumberInput value={f.min ? Number(f.min) : null} onChange={(v) => setF({ ...f, min: v == null ? '' : String(v) })} />
          </Field>
          <Field label="Amount to (₹)">
            <NumberInput value={f.max ? Number(f.max) : null} onChange={(v) => setF({ ...f, max: v == null ? '' : String(v) })} />
          </Field>
          <Field label="Date from">
            <input type="date" className="input" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />
          </Field>
          <Field label="Date to">
            <input type="date" className="input" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />
          </Field>
        </section>
      )}

      {!qs ? (
        <p className="help mt-6">Type at least part of a PO number (for example 26-27/0012), a store name, a bill number, a GSTIN, a site or an item such as “cement”. Use the filter button for amount and date ranges.</p>
      ) : !data && isLoading ? (
        <Skeleton className="mt-4 h-64" />
      ) : data && total === 0 ? (
        <div className="mt-4">
          <EmptyState icon={<SearchIcon className="h-6 w-6" />} title="Nothing found" body="Check the spelling, try fewer words, or widen the amount and date range." />
        </div>
      ) : data ? (
        <div className="mt-4 space-y-5">
          {data.sites.length > 0 && (
            <Group title="Sites" icon={<MapPin className="h-4 w-4" />}>
              {data.sites.map((s) => (
                <Row key={s.id} href={`/sites/${s.id}`} title={s.name} />
              ))}
            </Group>
          )}
          {data.orders.length > 0 && (
            <Group title="Orders" icon={<ClipboardList className="h-4 w-4" />}>
              {data.orders.map((o) => (
                <Row
                  key={o.id}
                  href={`/orders/${o.id}`}
                  title={`${o.type} ${o.number ?? o.draftRef}`}
                  sub={[o.vendor, o.site, displayDate(o.date)].filter(Boolean).join(' · ')}
                  extra={o.matchedLine ? `Item: ${o.matchedLine}` : undefined}
                  right={
                    <>
                      <span className="block font-semibold tabular-nums">{inr(o.total)}</span>
                      <StatusBadge status={o.status} />
                    </>
                  }
                />
              ))}
            </Group>
          )}
          {data.bills.length > 0 && (
            <Group title="Bills and quotations" icon={<FileText className="h-4 w-4" />}>
              {data.bills.map((b) => (
                <Row
                  key={b.id}
                  href={`/bills/${b.id}`}
                  title={`${b.kind === 'QUOTATION' ? 'Quotation' : 'Bill'} ${b.billNo ?? ''} · ${b.vendorName ?? 'Store not read'}`}
                  sub={[b.site, b.billDate ? displayDate(b.billDate) : null].filter(Boolean).join(' · ')}
                  right={
                    <>
                      <span className="block font-semibold tabular-nums">{b.grandTotal == null ? '—' : inr(b.grandTotal)}</span>
                      <StatusBadge status={b.status} />
                    </>
                  }
                />
              ))}
            </Group>
          )}
          {data.items.length > 0 && (
            <Group title="Items in the workbook" icon={<BookOpen className="h-4 w-4" />}>
              {data.items.map((i) => (
                <Row
                  key={i.id}
                  href={`/orders/${i.orderId}`}
                  title={i.item}
                  sub={[i.poNumber, i.vendor, i.site, displayDate(i.date)].filter(Boolean).join(' · ')}
                  extra={i.qty != null ? `${i.qty} ${i.unit ?? ''} × ${i.rate != null ? inr(i.rate) : '—'}` : undefined}
                  right={<span className="font-semibold tabular-nums">{inr(i.total)}</span>}
                />
              ))}
            </Group>
          )}
          {total >= 25 && <p className="help">Showing the most recent matches in each group. Add words or a date range to narrow it down.</p>}
        </div>
      ) : null}
    </div>
  );
}

function Group({ title, icon, children }: { title: string; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="h-section mb-2 flex items-center gap-2">
        {icon} {title}
      </h2>
      <ul className="card divide-y divide-line">{children}</ul>
    </section>
  );
}

function Row({ href, title, sub, extra, right }: { href: string; title: string; sub?: string; extra?: string; right?: React.ReactNode }) {
  return (
    <li>
      <Link href={href} className="flex min-h-[56px] items-center gap-3 px-4 py-2.5 hover:bg-navy-50/50">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{title}</span>
          {sub && <span className="block truncate text-xs text-ink-muted">{sub}</span>}
          {extra && <span className="block truncate text-xs text-ink-soft">{extra}</span>}
        </span>
        {right && <span className="shrink-0 text-right text-sm">{right}</span>}
      </Link>
    </li>
  );
}
