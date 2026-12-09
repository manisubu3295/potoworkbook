'use client';
import { ChevronLeft } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useFy } from '@/lib/fy';
import { useSession } from '@/lib/session';
import { useToast } from '@/components/toast';
import { Button, EmptyState, Field, NumberInput, PageHeader, Skeleton } from '@/components/ui';

/** Which financial years are offered on entry (first year and how many). Super Admin. */
export default function WorkspaceSettingsPage() {
  const { can } = useSession();
  const { years } = useFy();
  const toast = useToast();
  const [first, setFirst] = useState<number | null>(null);
  const [span, setSpan] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (years) {
      setFirst(years.settings.firstFyStart);
      setSpan(years.settings.span);
    }
  }, [years]);
  if (!can('manageDistricts')) return <EmptyState title="Super Admin only" body="Ask a Super Admin to change the years offered." />;
  if (!years) return <Skeleton className="h-48" />;
  const preview = first && span ? `${first}–${first + 1} … ${first + span - 1}–${first + span}` : '';
  return (
    <div className="mx-auto max-w-xl">
      <Link href="/settings" className="inline-flex min-h-[36px] items-center gap-1 text-sm text-ink-muted hover:text-navy-800">
        <ChevronLeft className="h-4 w-4" /> Settings
      </Link>
      <PageHeader title="Financial years" subtitle="The years people choose from when they open the app (April to March)." />
      <div className="card space-y-4 p-4">
        <Field label="First year" help="e.g. 2026 for 2026–2027">
          <NumberInput decimals={0} value={first} onChange={setFirst} />
        </Field>
        <Field label="Number of years" help="5 or 10 is usual">
          <NumberInput decimals={0} value={span} onChange={setSpan} />
        </Field>
        {preview && <p className="text-sm text-ink-muted">Offered: {preview}</p>}
        <Button
          loading={busy}
          disabled={!first || !span}
          onClick={async () => {
            setBusy(true);
            try {
              await api('/settings/workspace', { method: 'PUT', json: { firstFyStart: first, span } });
              toast.ok('Saved');
            } catch (e) {
              toast.error(e);
            } finally {
              setBusy(false);
            }
          }}
        >
          Save
        </Button>
      </div>
    </div>
  );
}
