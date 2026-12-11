'use client';
import { useSession } from '@/lib/session';
import { OrderList } from '@/components/orders/OrderList';
import { EmptyState, PageHeader } from '@/components/ui';

/** S10: orders waiting for approval (any year). */
export default function ApprovalsPage() {
  const { can, me } = useSession();
  if (me && !can('approve')) return <EmptyState title="Approvals are for Admins" body="Orders you send for approval appear under Orders › Waiting for approval." />;
  return (
    <div className="space-y-4">
      <PageHeader title="Approvals" subtitle="Open an order, check it against the bill and approve it. The number is given at approval." />
      <OrderList base={{ status: 'PENDING_APPROVAL' }} empty={{ title: 'Nothing to approve', body: 'Orders sent for approval will appear here.' }} />
    </div>
  );
}
