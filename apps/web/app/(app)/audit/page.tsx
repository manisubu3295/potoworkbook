'use client';
import clsx from 'clsx';
import { ChevronDown, FileSpreadsheet, History, X } from 'lucide-react';
import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import useSWR from 'swr';
import { fetcher } from '@/lib/api';
import { useSession } from '@/lib/session';
import { Button, EmptyState, Field, Skeleton } from '@/components/ui';

interface Entry {
  id: string;
  at: string;
  userEmail: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  ip: string | null;
  device: string | null;
  oldValue: unknown;
  newValue: unknown;
}
interface ListResponse {
  rows: Entry[];
  count: number;
  page: number;
  pageSize: number;
  actions: string[];
  entityTypes: string[];
}

const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const LINK: Record<string, (id: string) => string> = {
  Order: (id) => `/orders/${id}`,
  Bill: (id) => `/bills/${id}`,
  Quotation: (id) => `/quotations/${id}`,
  Estimate: (id) => `/estimates/${id}`,
};

/** Values that differ between old and new, one level deep (nested objects shown as JSON). */
function changes(oldV: unknown, newV: unknown): { key: string; from: string; to: string }[] {
  const o = (oldV && typeof oldV === 'object' ? oldV : {}) as Record<string, unknown>;
  const n = (newV && typeof newV === 'object' ? newV : {}) as Record<string, unknown>;
  const show = (v: unknown) => (v == null ? '—' : typeof v === 'object' ? JSON.stringify(v).slice(0, 400) : String(v));
  return [...new Set([...Object.keys(o), ...Object.keys(n)])].filter((k) => JSON.stringify(o[k]) !== JSON.stringify(n[k])).map((k) => ({ key: k, from: show(o[k]), to: show(n[k]) }));
}

export default function AuditPage() {
  return (
    <Suspense fallback={<Skeleton className="h-96" />}>
      <Audit />
    </Suspense>
  );
}

/** S16 Audit log: every create, edit, approval, export and login. Read-only. */
function Audit() {
  const params = useSearchParams();
  const { me } = useSession();
  const [f, setF] = useState({ entityType: params.get('entityType') ?? '', entityId: params.get('entityId') ?? '', action: '', user: '', from: '', to: '' });
  const [typed, setTyped] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setF((x) => (x.user === typed ? x : { ...x, user: typed })), 350);
    return () => clearTimeout(t);
  }, [typed]);
  useEffect(() => setPage(1), [f]);
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  const { data, error, isLoading } = useSWR<ListResponse>(`/audit?${qs}${qs ? '&' : ''}page=${page}`, fetcher, { keepPreviousData: true });
  const pages = data ? Math.max(1, Math.ceil(data.count / data.pageSize)) : 1;
  const filtered = Object.values(f).some(Boolean);

  return (
    <div className="mx-auto max-w-5xl pb-24">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="h-page">Audit log</h1>
          <p className="text-sm text-ink-muted">{me?.role === 'STAFF' ? 'Your own actions.' : 'Every create, edit, approval, export and sign-in. Entries can never be changed or removed.'}</p>
        </div>
        <a href={`/api/audit/export.xlsx?${qs}`} className="btn-secondary min-h-[44px]">
          <FileSpreadsheet className="h-4 w-4" /> Excel
        </a>
      </div>

      <section className="card mt-4 grid gap-3 p-4 sm:grid-cols-3 lg:grid-cols-5" aria-label="Filters">
        <Field label="Record type">
          <select className="input" value={f.entityType} onChange={(e) => setF({ ...f, entityType: e.target.value, entityId: '' })}>
            <option value="">All</option>
            {(data?.entityTypes ?? []).map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </Field>
        <Field label="Action">
          <select className="input" value={f.action} onChange={(e) => setF({ ...f, action: e.target.value })}>
            <option value="">All</option>
            {(data?.actions ?? []).map((a) => (
              <option key={a}>{a}</option>
            ))}
          </select>
        </Field>
        <Field label="User email">
          <input className="input" placeholder="Anyone" value={typed} onChange={(e) => setTyped(e.target.value)} />
        </Field>
        <Field label="From">
          <input type="date" className="input" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />
        </Field>
        <Field label="To">
          <input type="date" className="input" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />
        </Field>
      </section>
      {filtered && (
        <Button
          variant="ghost"
          className="mt-2"
          onClick={() => {
            setTyped('');
            setF({ entityType: '', entityId: '', action: '', user: '', from: '', to: '' });
          }}
        >
          <X className="h-4 w-4" /> Clear filters{f.entityId ? ' (showing one record)' : ''}
        </Button>
      )}

      {error && <p className="mt-4 rounded-lg border border-danger/30 bg-danger-bg px-3 py-2 text-sm text-danger">{error.message}</p>}
      {!data && isLoading ? (
        <Skeleton className="mt-4 h-72" />
      ) : !data?.rows.length ? (
        <div className="mt-4">
          <EmptyState icon={<History className="h-6 w-6" />} title="No entries" body={filtered ? 'Nothing matches these filters.' : 'Actions will be recorded here.'} />
        </div>
      ) : (
        <>
          <ul className="card mt-4 divide-y divide-line">
            {data.rows.map((r) => {
              const diff = changes(r.oldValue, r.newValue);
              const isOpen = open === r.id;
              const href = r.entityId && LINK[r.entityType]?.(r.entityId);
              return (
                <li key={r.id}>
                  <button aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : r.id)} className="flex min-h-[56px] w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-navy-50/50">
                    <span className="chip shrink-0 bg-navy-50 text-navy-700">{r.action}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm">
                        {r.entityType}
                        {r.entityId ? <span className="text-ink-muted"> · {r.entityId.slice(-8)}</span> : null}
                      </span>
                      <span className="block truncate text-xs text-ink-muted">
                        {when(r.at)} · {r.userEmail ?? 'system'}
                      </span>
                    </span>
                    <ChevronDown className={clsx('h-4 w-4 shrink-0 text-ink-faint transition-transform', isOpen && 'rotate-180')} />
                  </button>
                  {isOpen && (
                    <div className="space-y-2 bg-navy-50/30 px-4 pb-3 pt-1 text-xs">
                      {href && (
                        <a href={href} className="font-medium text-navy-700 underline">
                          Open this {r.entityType.toLowerCase()}
                        </a>
                      )}
                      {diff.length ? (
                        <table className="w-full">
                          <thead className="text-left text-ink-muted">
                            <tr>
                              <th className="py-1 pr-2">Field</th>
                              <th className="py-1 pr-2">Before</th>
                              <th className="py-1">After</th>
                            </tr>
                          </thead>
                          <tbody>
                            {diff.map((d) => (
                              <tr key={d.key} className="align-top">
                                <td className="py-1 pr-2 font-medium">{d.key}</td>
                                <td className="break-all py-1 pr-2 text-ink-muted">{d.from}</td>
                                <td className="break-all py-1">{d.to}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      ) : (
                        <p className="text-ink-muted">No values recorded.</p>
                      )}
                      <p className="text-ink-faint">
                        {r.ip ? `IP ${r.ip}` : ''}
                        {r.device ? ` · ${r.device}` : ''}
                      </p>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          <div className="mt-3 flex items-center justify-between text-sm">
            <span className="text-ink-muted">{data.count} entries</span>
            {pages > 1 && (
              <div className="flex items-center gap-2">
                <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                  Previous
                </Button>
                <span className="tabular-nums">
                  {page} / {pages}
                </span>
                <Button variant="secondary" disabled={page >= pages} onClick={() => setPage(page + 1)}>
                  Next
                </Button>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
