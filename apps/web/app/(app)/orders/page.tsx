'use client';
import clsx from 'clsx';
import { ChevronLeft, ChevronRight, MapPin } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import useSWR from 'swr';
import { fetcher } from '@/lib/api';
import { useFy } from '@/lib/fy';
import { OrderList } from '@/components/orders/OrderList';
import { EmptyState, ListSkeleton, Money, PageHeader } from '@/components/ui';

interface SiteCount {
  siteId: string;
  site: string;
  code: string | null;
  district: string;
  po: number;
  wo: number;
  open: number;
  total: number;
}

const TABS = [
  ['APPROVED', 'Completed'],
  ['DRAFT', 'Drafts'],
  ['PENDING_APPROVAL', 'Waiting for approval'],
  ['CANCELLED', 'Cancelled'],
] as const;

/** PO page: first the financial year, then the site, then that site's completed POs and WOs. */
export default function OrdersPage() {
  return (
    <Suspense fallback={<ListSkeleton />}>
      <OrdersSteps />
    </Suspense>
  );
}

function OrdersSteps() {
  const router = useRouter();
  const params = useSearchParams();
  const { fy: savedFy, years } = useFy();
  const fy = params.get('fy');
  const siteId = params.get('site');
  const status = params.get('status') || 'APPROVED';
  const go = (next: Record<string, string | null>) => {
    const p = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(next)) v ? p.set(k, v) : p.delete(k);
    router.push(`/orders${p.toString() ? `?${p}` : ''}`);
  };

  // 1. financial year
  if (!fy) {
    const options = years?.options ?? [];
    return (
      <div className="space-y-4">
        <PageHeader title="PO" subtitle="Choose the financial year." />
        {!years ? (
          <ListSkeleton />
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {options.map((o) => (
              <li key={o.label}>
                <button
                  onClick={() => go({ fy: o.label, site: null, status: null })}
                  className={clsx('card flex min-h-[64px] w-full items-center justify-between px-4 text-left hover:bg-navy-50/50', o.label === (savedFy ?? years.current) && 'ring-2 ring-navy-700')}
                >
                  <span>
                    <span className="block font-semibold">FY {o.label}</span>
                    <span className="text-xs text-ink-muted">1 April {o.start} to 31 March {o.start + 1}{o.label === years.current ? ' · this year' : ''}</span>
                  </span>
                  <ChevronRight className="h-5 w-5 text-ink-faint" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  // 2. site
  if (!siteId) return <SitePicker fy={fy} onBack={() => go({ fy: null })} onPick={(id) => go({ site: id })} />;

  // 3. that site's orders: completed POs and WOs first
  return <SiteOrders fy={fy} siteId={siteId} status={status} onStatus={(s) => go({ status: s === 'APPROVED' ? null : s })} />;
}

function SitePicker({ fy, onBack, onPick }: { fy: string; onBack: () => void; onPick: (siteId: string) => void }) {
  const { data, isLoading } = useSWR<SiteCount[]>(`/orders/by-site?fy=${encodeURIComponent(fy)}`, fetcher);
  return (
    <div className="space-y-4">
      <button onClick={onBack} className="inline-flex min-h-[36px] items-center gap-1 text-sm text-ink-muted hover:text-navy-800">
        <ChevronLeft className="h-4 w-4" /> Financial years
      </button>
      <PageHeader title={`PO · FY ${fy}`} subtitle="Choose the site." />
      {isLoading && !data ? (
        <ListSkeleton />
      ) : !data?.length ? (
        <EmptyState title={`No orders in FY ${fy}`} body="Pick another year, or make an order from a bill on the site's page." />
      ) : (
        <ul className="card divide-y divide-line">
          {data.map((s) => (
            <li key={s.siteId}>
              <button onClick={() => onPick(s.siteId)} className="flex min-h-[68px] w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-navy-50/50">
                <span className="grid h-10 w-12 shrink-0 place-items-center rounded-lg bg-navy-50 font-mono text-xs font-semibold text-navy-800">{s.code ?? <MapPin className="h-4 w-4" />}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{s.site}</span>
                  <span className="block truncate text-xs text-ink-muted">
                    {s.district} · {s.po} PO · {s.wo} WO completed{s.open ? ` · ${s.open} open` : ''}
                  </span>
                </span>
                <Money value={String(s.total)} className="shrink-0 text-sm" />
                <ChevronRight className="h-5 w-5 shrink-0 text-ink-faint" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SiteOrders({ fy, siteId, status, onStatus }: { fy: string; siteId: string; status: string; onStatus: (s: string) => void }) {
  const { data } = useSWR<SiteCount[]>(`/orders/by-site?fy=${encodeURIComponent(fy)}`, fetcher);
  const site = data?.find((s) => s.siteId === siteId);
  return (
    <div className="space-y-4">
      <Link href={`/orders?fy=${encodeURIComponent(fy)}`} className="inline-flex min-h-[36px] items-center gap-1 text-sm text-ink-muted hover:text-navy-800">
        <ChevronLeft className="h-4 w-4" /> Sites in FY {fy}
      </Link>
      <PageHeader title={site?.site ?? 'Site'} subtitle={`FY ${fy} · ${status === 'APPROVED' ? 'completed Purchase and Work Orders' : 'Purchase and Work Orders'}`} />
      <div role="tablist" aria-label="Status" className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
        {TABS.map(([k, l]) => (
          <button key={k} role="tab" aria-selected={status === k} onClick={() => onStatus(k)} className={clsx('min-h-[40px] shrink-0 rounded-full px-4 text-sm', status === k ? 'bg-navy-800 text-white' : 'bg-navy-50 text-navy-800 hover:bg-navy-100')}>
            {l}
          </button>
        ))}
      </div>
      <OrderList
        key={`${siteId}:${status}`}
        base={{ status, fy, siteId }}
        empty={{ title: status === 'APPROVED' ? 'No completed orders yet' : 'Nothing here', body: 'Orders of this site in this year appear here.' }}
      />
    </div>
  );
}
