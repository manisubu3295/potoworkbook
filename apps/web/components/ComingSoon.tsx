import Link from 'next/link';
import { EmptyState, PageHeader } from './ui';

/** Placeholder for screens of later delivery phases, so links never end in a 404. */
export function ComingSoon({ title, phase, body }: { title: string; phase: number; body: string }) {
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title={title} />
      <EmptyState
        title={`Arrives in phase ${phase}`}
        body={body}
        action={
          <Link href="/bills" className="btn-secondary">
            Go to bills
          </Link>
        }
      />
    </div>
  );
}
