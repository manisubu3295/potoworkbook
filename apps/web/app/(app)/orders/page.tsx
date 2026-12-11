'use client';
import clsx from 'clsx';
import { useEffect, useState } from 'react';
import { useFy } from '@/lib/fy';
import { OrderList } from '@/components/orders/OrderList';
import { PageHeader } from '@/components/ui';

const TABS = [
  ['', 'All'],
  ['DRAFT', 'Drafts'],
  ['PENDING_APPROVAL', 'Waiting for approval'],
  ['APPROVED', 'Approved'],
  ['CANCELLED', 'Cancelled'],
] as const;

/** S9: orders of the chosen financial year. */
export default function OrdersPage() {
  const { fy } = useFy();
  const [status, setStatus] = useState('');
  useEffect(() => setStatus(new URLSearchParams(window.location.search).get('status') ?? ''), []);
  return (
    <div className="space-y-4">
      <PageHeader title="Orders" subtitle={fy ? `Purchase and Work Orders dated in FY ${fy}` : 'Purchase and Work Orders'} />
      <div role="tablist" aria-label="Status" className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
        {TABS.map(([k, l]) => (
          <button key={k} role="tab" aria-selected={status === k} onClick={() => setStatus(k)} className={clsx('min-h-[40px] shrink-0 rounded-full px-4 text-sm', status === k ? 'bg-navy-800 text-white' : 'bg-navy-50 text-navy-800 hover:bg-navy-100')}>
            {l}
          </button>
        ))}
      </div>
      <OrderList key={status} base={{ ...(status ? { status } : {}), ...(fy ? { fy } : {}) }} empty={{ title: 'No orders yet', body: 'Open a site, upload a bill and create the PO or WO from it.' }} />
    </div>
  );
}
