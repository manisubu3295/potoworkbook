'use client';
import clsx from 'clsx';
import { AlertTriangle, Camera, ChevronRight, Copy, Loader2, Search } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import useSWR from 'swr';
import { fetcher } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { useSession } from '@/lib/session';
import { EmptyState, ListSkeleton, Money, PageHeader, StatusBadge } from '@/components/ui';

interface Row {
  id: string;
  status: string;
  kind: 'BILL' | 'QUOTATION';
  path: string | null;
  vendorName: string | null;
  billNo: string | null;
  billDate: string | null;
  grandTotal: string | null;
  createdAt: string;
  duplicateOfId: string | null;
  pages: number[];
  site: string;
  file: { id: string; originalName: string };
}
interface Pending {
  id: string;
  originalName: string;
  status: string;
  progress: number;
  createdAt: string;
  site: string;
}
interface ListResult {
  total: number;
  page: number;
  pageSize: number;
  rows: Row[];
  pendingFiles: Pending[];
}

const TABS = [
  { key: 'todo', label: 'To check', status: 'NEEDS_REVIEW,FAILED,UPLOADED,EXTRACTING' },
  { key: 'checked', label: 'Checked', status: 'REVIEWED' },
  { key: 'ordered', label: 'Order created', status: 'PO_CREATED' },
  { key: 'all', label: 'All', status: '' },
] as const;

const PATH_LABEL: Record<string, string> = { RULES: 'Read from PDF', OCR: 'Read from scan', AI: 'Read automatically', MANUAL: 'Needs typing' };

export default function BillsPage() {
  return (
    <Suspense fallback={<ListSkeleton />}>
      <BillsList />
    </Suspense>
  );
}

/** S4: bills list. Default tab shows only what needs attention. */
function BillsList() {
  const t = useT();
  const router = useRouter();
  const sp = useSearchParams();
  const { can } = useSession();
  const statusParam = sp.get('status');
  const fileId = sp.get('file');
  const initialTab = statusParam === 'REVIEWED' ? 'checked' : statusParam === 'PO_CREATED' ? 'ordered' : statusParam === '' ? 'all' : 'todo';
  const [tab, setTab] = useState<(typeof TABS)[number]['key']>(initialTab);
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [page, setPage] = useState(1);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [sort, setSort] = useState<'newest' | 'oldest'>('newest');
  useEffect(() => {
    const h = setTimeout(() => setDebounced(q), 300);
    return () => clearTimeout(h);
  }, [q]);
  useEffect(() => setPage(1), [tab, debounced, from, to, sort]);

  const status = TABS.find((x) => x.key === tab)!.status;
  const params = new URLSearchParams();
  if (status && !fileId) params.set('status', status);
  if (debounced) params.set('q', debounced);
  if (fileId) params.set('fileId', fileId);
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  if (sort === 'oldest') params.set('sort', 'oldest');
  params.set('page', String(page));
  const { data, isLoading } = useSWR<ListResult>(`/bills?${params}`, fetcher, {
    refreshInterval: (d) => (d?.pendingFiles?.length || d?.rows.some((r) => r.status === 'EXTRACTING') ? 3000 : 30_000),
    keepPreviousData: true,
  });

  const empty = !isLoading && data && !data.rows.length && !data.pendingFiles.length;
  return (
    <div>
      <PageHeader
        title={t('bills')}
        subtitle={fileId ? 'Bills from one uploaded file' : undefined}
        actions={
          can('upload') ? (
            <Link href="/scan" className="btn-primary">
              <Camera className="h-4 w-4" /> {t('scanBill')}
            </Link>
          ) : undefined
        }
      />

      {fileId ? (
        <button className="btn-ghost mb-3 -ml-2" onClick={() => router.push('/bills')}>
          ← All bills
        </button>
      ) : (
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center">
          <div role="tablist" aria-label="Bill status" className="flex gap-1 overflow-x-auto rounded-xl bg-navy-50/70 p-1">
            {TABS.map((x) => (
              <button
                key={x.key}
                role="tab"
                aria-selected={tab === x.key}
                onClick={() => setTab(x.key)}
                className={clsx('min-h-[40px] whitespace-nowrap rounded-lg px-3 text-sm', tab === x.key ? 'bg-white font-semibold text-navy-800 shadow-card' : 'text-ink-muted')}
              >
                {x.label}
              </button>
            ))}
          </div>
          <label className="relative flex-1 sm:max-w-xs">
            <span className="sr-only">{t('search')}</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" />
            <input className="input pl-9" placeholder="File name, shop, bill no. or GST no." value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
        </div>
      )}
      {!fileId && (
        <div className="mb-4 flex flex-wrap items-end gap-3">
          <label className="text-sm">
            <span className="mb-1 block text-ink-muted">Bill date from</span>
            <input type="date" className="input" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="text-sm">
            <span className="mb-1 block text-ink-muted">to</span>
            <input type="date" className="input" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
          </label>
          <label className="text-sm">
            <span className="mb-1 block text-ink-muted">Order</span>
            <select className="input" value={sort} onChange={(e) => setSort(e.target.value as 'newest' | 'oldest')}>
              <option value="newest">Bill date, newest first</option>
              <option value="oldest">Bill date, oldest first</option>
            </select>
          </label>
          {(from || to) && (
            <button className="btn-ghost min-h-[44px]" onClick={() => { setFrom(''); setTo(''); }}>
              Clear dates
            </button>
          )}
        </div>
      )}

      {isLoading && !data ? (
        <ListSkeleton />
      ) : empty ? (
        <EmptyState
          title={tab === 'todo' && !debounced && !from && !to ? 'All bills are checked' : 'No bills found'}
          body={tab === 'todo' && !debounced && !from && !to ? 'Scan a new bill when the site sends one.' : 'Try another search, tab or dates.'}
          action={can('upload') ? <Link href="/scan" className="btn-primary">{t('scanBill')}</Link> : undefined}
        />
      ) : (
        <>
          <ul className="card divide-y divide-line">
            {data?.pendingFiles.map((f) => (
              <li key={f.id} className="flex min-h-[64px] items-center gap-3 px-4 py-2">
                <Loader2 className="h-5 w-5 shrink-0 animate-spin text-navy-700" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{f.originalName}</p>
                  <div className="mt-1 h-1 overflow-hidden rounded-full bg-navy-50">
                    <div className="h-full bg-navy-600 transition-all duration-700" style={{ width: `${Math.max(5, f.progress)}%` }} />
                  </div>
                  <p className="mt-0.5 text-xs text-ink-muted">Reading… {f.site}</p>
                </div>
              </li>
            ))}
            {data?.rows.map((b) => (
              <li key={b.id}>
                <Link href={`/bills/${b.id}`} className="flex min-h-[68px] items-center gap-3 px-4 py-2.5 hover:bg-navy-50/50">
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-1.5 truncate font-medium">
                      {b.duplicateOfId && <Copy className="h-3.5 w-3.5 shrink-0 text-attention" aria-label="Possible duplicate" />}
                      {b.status === 'FAILED' && <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-danger" aria-label="Could not read" />}
                      <span className="truncate">{b.vendorName || 'Shop not read yet'}</span>
                      {b.kind === 'QUOTATION' && <span className="chip bg-navy-50 text-navy-700">Quotation</span>}
                    </p>
                    <p className="truncate text-xs text-ink-muted">
                      {[b.billNo && `Bill ${b.billNo}`, b.billDate && new Date(b.billDate).toLocaleDateString('en-IN'), b.site, b.path && PATH_LABEL[b.path]].filter(Boolean).join(' · ')}
                    </p>
                    <p className="truncate text-xs text-ink-faint">{b.file.originalName}</p>
                  </div>
                  <div className="shrink-0 text-right">
                    <Money value={b.grandTotal} className="block text-sm font-semibold" />
                    <StatusBadge status={b.status} />
                  </div>
                  <ChevronRight className="h-4 w-4 shrink-0 text-ink-faint" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
          {data && data.total > data.page * data.pageSize && (
            <div className="mt-4 flex justify-center">
              <button className="btn-secondary" onClick={() => setPage((p) => p + 1)}>
                Show more ({data.total - data.page * data.pageSize} left)
              </button>
            </div>
          )}
          {data && page > 1 && (
            <div className="mt-2 flex justify-center">
              <button className="btn-ghost" onClick={() => setPage(1)}>
                Back to first page
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
