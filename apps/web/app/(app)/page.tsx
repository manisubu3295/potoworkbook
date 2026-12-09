'use client';
import { Camera, ChevronRight, ClipboardCheck, FileClock, Loader2, ReceiptText } from 'lucide-react';
import Link from 'next/link';
import useSWR from 'swr';
import { fetcher } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { useSession } from '@/lib/session';
import { EmptyState, Money, Skeleton, StatusBadge } from '@/components/ui';

interface Dashboard {
  counts: { needsReview: number; extracting: number; pendingApproval: number; approvedThisMonth: number; drafts: number };
  recentBills: { id: string; vendorName: string | null; billNo: string | null; grandTotal: string | null; status: string; createdAt: string; site: string }[];
  recentOrders: { id: string; type: string; number: string | null; draftRef: string; status: string; vendorName: string | null; grandTotal: string; createdAt: string }[];
}

export default function HomePage() {
  const t = useT();
  const { me, can } = useSession();
  const { data, isLoading } = useSWR<Dashboard>('/dashboard', fetcher, { refreshInterval: 15_000 });

  const tiles = [
    { label: t('needsReview'), value: data?.counts.needsReview, href: '/bills?status=NEEDS_REVIEW', icon: ReceiptText, tone: 'text-attention' },
    { label: 'Reading now', value: data?.counts.extracting, href: '/bills?status=EXTRACTING', icon: Loader2, tone: 'text-navy-700' },
    { label: t('pendingApproval'), value: data?.counts.pendingApproval, href: can('approve') ? '/approvals' : '/orders?status=PENDING_APPROVAL', icon: FileClock, tone: 'text-attention' },
    { label: t('approvedThisMonth'), value: data?.counts.approvedThisMonth, href: '/orders?status=APPROVED', icon: ClipboardCheck, tone: 'text-ok' },
  ];

  return (
    <div className="animate-fadeUp space-y-6">
      <div>
        <p className="text-sm text-ink-muted">Welcome{me ? `, ${me.name.split(' ')[0]}` : ''}</p>
        <h1 className="h-page">What would you like to do?</h1>
      </div>

      {can('upload') && (
        <Link href="/scan" className="group flex items-center gap-4 rounded-2xl bg-navy-800 p-5 text-white shadow-lift transition hover:bg-navy-900 sm:p-6">
          <span className="grid h-14 w-14 shrink-0 place-items-center rounded-xl bg-white/10">
            <Camera className="h-7 w-7" />
          </span>
          <span className="flex-1">
            <span className="block text-lg font-semibold">{t('scanBill')}</span>
            <span className="block text-sm text-navy-100">{t('scanBillHelp')}</span>
          </span>
          <ChevronRight className="h-6 w-6 opacity-70 transition group-hover:translate-x-0.5" />
        </Link>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tiles.map((tile) => (
          <Link key={tile.label} href={tile.href} className="card flex min-h-[96px] flex-col justify-between p-4 transition hover:border-navy-200">
            <span className="flex items-center gap-2 text-sm text-ink-muted">
              <tile.icon className={`h-4 w-4 ${tile.tone}`} />
              {tile.label}
            </span>
            {isLoading ? <Skeleton className="h-7 w-12" /> : <span className="text-2xl font-semibold tabular-nums">{tile.value ?? 0}</span>}
          </Link>
        ))}
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <section>
          <div className="mb-2 flex items-center justify-between">
            <h2 className="h-section">Recent bills</h2>
            <Link href="/bills" className="text-sm font-medium text-navy-700">
              See all
            </Link>
          </div>
          {isLoading ? (
            <Skeleton className="h-40" />
          ) : data?.recentBills.length ? (
            <ul className="card divide-y divide-line">
              {data.recentBills.map((b) => (
                <li key={b.id}>
                  <Link href={`/bills/${b.id}`} className="flex min-h-[60px] items-center gap-3 px-4 py-2 hover:bg-navy-50/50">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{b.vendorName || 'Vendor not read yet'}</p>
                      <p className="truncate text-xs text-ink-muted">
                        {b.billNo ? `Bill ${b.billNo} · ` : ''}
                        {b.site}
                      </p>
                    </div>
                    <div className="text-right">
                      <Money value={b.grandTotal} className="block text-sm" />
                      <StatusBadge status={b.status} />
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState title="No bills yet" body="Scan the first vendor bill from a site to get started." action={can('upload') ? <Link href="/scan" className="btn-primary">{t('scanBill')}</Link> : undefined} />
          )}
        </section>
        <section>
          <div className="mb-2 flex items-center justify-between">
            <h2 className="h-section">Recent orders</h2>
            <Link href="/orders" className="text-sm font-medium text-navy-700">
              See all
            </Link>
          </div>
          {isLoading ? (
            <Skeleton className="h-40" />
          ) : data?.recentOrders.length ? (
            <ul className="card divide-y divide-line">
              {data.recentOrders.map((o) => (
                <li key={o.id}>
                  <Link href={`/orders/${o.id}`} className="flex min-h-[60px] items-center gap-3 px-4 py-2 hover:bg-navy-50/50">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{o.number ?? o.draftRef}</p>
                      <p className="truncate text-xs text-ink-muted">
                        {o.type} · {o.vendorName ?? '—'}
                      </p>
                    </div>
                    <div className="text-right">
                      <Money value={o.grandTotal} className="block text-sm" />
                      <StatusBadge status={o.status} />
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState title="No orders yet" body="Orders appear here once you create a PO or WO from a checked bill." />
          )}
        </section>
      </div>
    </div>
  );
}
