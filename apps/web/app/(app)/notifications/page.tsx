'use client';
import clsx from 'clsx';
import { Bell } from 'lucide-react';
import Link from 'next/link';
import useSWR, { useSWRConfig } from 'swr';
import { api, fetcher } from '@/lib/api';
import { Button, EmptyState, ListSkeleton, PageHeader } from '@/components/ui';

interface Note {
  id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  read: boolean;
  createdAt: string;
}

export default function NotificationsPage() {
  const { data, mutate } = useSWR<Note[]>('/notifications', fetcher);
  const { mutate: global } = useSWRConfig();
  const refresh = () => (mutate(), global('/notifications/unread-count'));
  const markRead = (id: string) => api(`/notifications/${id}/read`, { method: 'POST' }).then(refresh).catch(() => undefined);
  const unread = data?.filter((n) => !n.read).length ?? 0;
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader
        title="Notifications"
        actions={unread ? <Button variant="secondary" onClick={() => api('/notifications/read-all', { method: 'POST' }).then(refresh)}>Mark all as read</Button> : undefined}
      />
      {!data ? (
        <ListSkeleton />
      ) : !data.length ? (
        <EmptyState title="Nothing new" body="You will be told here when a bill has been read or an order needs approval." />
      ) : (
        <ul className="card divide-y divide-line">
          {data.map((n) => {
            const inner = (
              <div className="flex gap-3 px-4 py-3">
                <Bell className={clsx('mt-0.5 h-4 w-4 shrink-0', n.read ? 'text-ink-faint' : 'text-navy-700')} aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className={clsx('text-sm', !n.read && 'font-semibold')}>{n.title}</p>
                  {n.body && <p className="text-sm text-ink-muted">{n.body}</p>}
                  <p className="mt-0.5 text-xs text-ink-faint">{new Date(n.createdAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</p>
                </div>
                {!n.read && <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-navy-700" aria-label="Unread" />}
              </div>
            );
            return (
              <li key={n.id}>
                {n.link ? (
                  <Link href={n.link} onClick={() => !n.read && markRead(n.id)} className="block min-h-[56px] hover:bg-navy-50/50">
                    {inner}
                  </Link>
                ) : (
                  <button className="block w-full text-left hover:bg-navy-50/50" onClick={() => !n.read && markRead(n.id)}>
                    {inner}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
