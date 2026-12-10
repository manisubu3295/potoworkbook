'use client';
import clsx from 'clsx';
import { BarChart3, FileDown, FileSpreadsheet, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useState } from 'react';
import useSWR from 'swr';
import { displayDate } from '@pow/core';
import { fetcher } from '@/lib/api';
import { useFy } from '@/lib/fy';
import { inr } from '@/components/review/model';
import { Button, EmptyState, Field, SearchSelect, Skeleton } from '@/components/ui';

type ColType = 'text' | 'money' | 'number' | 'date' | 'percent';
interface Table {
  title?: string;
  columns: { key: string; label: string; type?: ColType }[];
  rows: Record<string, any>[];
  total?: Record<string, any>;
  note?: string;
}
interface Report {
  kind: string;
  title: string;
  filters: [string, string][];
  tables: Table[];
}

const REPORTS = [
  { kind: 'po-register', title: 'PO / WO register', body: 'Every numbered order by district, with cancelled ones marked.' },
  { kind: 'vendor-spend', title: 'Store-wise spend', body: 'Approved orders totalled by store or vendor.' },
  { kind: 'site-spend', title: 'Site-wise spend', body: 'Approved orders totalled by site.' },
  { kind: 'gst-summary', title: 'GST summary', body: 'Taxable value, CGST, SGST and IGST by rate and by GSTIN.' },
  { kind: 'pending-approvals', title: 'Pending approvals', body: 'Orders waiting for an Admin, oldest first.' },
  { kind: 'cancelled', title: 'Cancelled orders', body: 'With who cancelled, when and why.' },
  { kind: 'extraction', title: 'Bill reading', body: 'How bills were read, totals-check pass rate and fixes needed.' },
];

const cell = (v: any, t?: ColType) => {
  if (v == null || v === '') return '';
  if (t === 'money') return inr(Number(v));
  if (t === 'number') return Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  if (t === 'percent') return `${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`;
  if (t === 'date') return displayDate(v);
  return String(v);
};
const right = (t?: ColType) => t === 'money' || t === 'number' || t === 'percent';

export default function ReportsPage() {
  return (
    <Suspense fallback={<Skeleton className="h-96" />}>
      <Reports />
    </Suspense>
  );
}

/** S17 Reports: pick a report, filter, read it on screen, export to Excel or PDF. */
function Reports() {
  const params = useSearchParams();
  const router = useRouter();
  const kind = params.get('r') ?? 'po-register';
  const { fy: myFy, years } = useFy();
  const [f, setF] = useState({ fy: '', districtId: '', siteId: '', type: '', from: '', to: '' });
  useEffect(() => {
    if (!f.fy && myFy) setF((x) => ({ ...x, fy: myFy }));
  }, [myFy]); // eslint-disable-line react-hooks/exhaustive-deps
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  const { data, error, isLoading } = useSWR<Report>(`/reports/${kind}?${qs}`, fetcher, { keepPreviousData: true });
  const { data: districts } = useSWR<{ id: string; name: string }[]>('/districts', fetcher);
  const { data: sites } = useSWR<{ id: string; name: string; districtId: string }[]>('/sites', fetcher);
  const districtOptions = useMemo(() => [{ value: '', label: 'All districts' }, ...(districts ?? []).map((d) => ({ value: d.id, label: d.name }))], [districts]);
  const siteOptions = useMemo(() => [{ value: '', label: 'All sites' }, ...(sites ?? []).filter((s) => !f.districtId || s.districtId === f.districtId).map((s) => ({ value: s.id, label: s.name }))], [sites, f.districtId]);
  const def = REPORTS.find((r) => r.kind === kind) ?? REPORTS[0];
  const ordersReport = kind !== 'extraction';

  return (
    <div className="mx-auto max-w-6xl pb-24">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="h-page">Reports</h1>
          <p className="text-sm text-ink-muted">{def.body}</p>
        </div>
<div className="flex w-full flex-wrap gap-2 sm:order-last sm:w-auto">
        <a href={`/api/purchase-files/export.xlsx?${new URLSearchParams(Object.entries({ fy: f.fy, from: f.from, to: f.to, districtId: f.districtId, siteId: f.siteId, type: f.type }).filter(([, v]) => v) as [string, string][]).toString()}`} className="btn-secondary min-h-[44px]" title="Bill, estimate, order and workbook, one sheet each">
          <FileSpreadsheet className="h-4 w-4" /> Everything in one Excel
        </a>
        <a href={`/api/purchase-files/export.pdf?${new URLSearchParams(Object.entries({ fy: f.fy, from: f.from, to: f.to, districtId: f.districtId, siteId: f.siteId, type: f.type }).filter(([, v]) => v) as [string, string][]).toString()}`} target="_blank" rel="noreferrer" className="btn-secondary min-h-[44px]" title="Bill, estimate, order and workbook, one sheet each">
          <FileDown className="h-4 w-4" /> Everything in one PDF
        </a>
        </div>
        <div className="flex gap-2">
          <a href={`/api/reports/${kind}?${qs}${qs ? '&' : ''}format=xlsx`} className="btn-secondary min-h-[44px]">
            <FileSpreadsheet className="h-4 w-4" /> Excel
          </a>
          <a href={`/api/reports/${kind}?${qs}${qs ? '&' : ''}format=pdf`} target="_blank" rel="noreferrer" className="btn-primary min-h-[44px]">
            <FileDown className="h-4 w-4" /> PDF
          </a>
        </div>
      </div>

      <nav aria-label="Reports" className="mt-4 flex gap-2 overflow-x-auto pb-1">
        {REPORTS.map((r) => (
          <button
            key={r.kind}
            onClick={() => router.replace(`/reports?r=${r.kind}`)}
            aria-current={r.kind === kind ? 'page' : undefined}
            className={clsx('min-h-[40px] shrink-0 rounded-full border px-4 text-sm', r.kind === kind ? 'border-navy-700 bg-navy-800 font-semibold text-white' : 'border-line bg-white text-ink-soft hover:border-navy-200')}
          >
            {r.title}
          </button>
        ))}
      </nav>

      <section className="card mt-3 grid gap-3 p-4 sm:grid-cols-3 lg:grid-cols-6" aria-label="Filters">
        <Field label="Financial year">
          <select className="input" value={f.fy} onChange={(e) => setF({ ...f, fy: e.target.value })}>
            <option value="">All years</option>
            {(years?.options ?? []).map((y) => (
              <option key={y.label} value={y.label}>
                20{y.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="District">
          <SearchSelect value={f.districtId} onChange={(v) => setF({ ...f, districtId: v, siteId: '' })} options={districtOptions} placeholder="All districts" ariaLabel="District" />
        </Field>
        <Field label="Site">
          <SearchSelect value={f.siteId} onChange={(v) => setF({ ...f, siteId: v })} options={siteOptions} placeholder="All sites" ariaLabel="Site" />
        </Field>
        <Field label="Type">
          <select className="input" value={f.type} disabled={!ordersReport} onChange={(e) => setF({ ...f, type: e.target.value })}>
            <option value="">PO and WO</option>
            <option value="PO">Purchase orders</option>
            <option value="WO">Work orders</option>
          </select>
        </Field>
        <Field label={ordersReport ? 'Order date from' : 'Uploaded from'}>
          <input type="date" className="input" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />
        </Field>
        <Field label="To">
          <input type="date" className="input" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />
        </Field>
      </section>
      {(f.districtId || f.siteId || f.type || f.from || f.to) && (
        <Button variant="ghost" className="mt-2" onClick={() => setF({ fy: f.fy, districtId: '', siteId: '', type: '', from: '', to: '' })}>
          <X className="h-4 w-4" /> Clear filters
        </Button>
      )}

      {error && <p className="mt-4 rounded-lg border border-danger/30 bg-danger-bg px-3 py-2 text-sm text-danger">{error.message}</p>}
      {!data && isLoading ? (
        <Skeleton className="mt-4 h-72" />
      ) : data && data.kind === kind ? (
        data.tables.every((t) => !t.rows.length) ? (
          <div className="mt-4">
            <EmptyState icon={<BarChart3 className="h-6 w-6" />} title="Nothing to show" body="No records match these filters. Try another year or clear a filter." />
          </div>
        ) : (
          data.tables.map((t, i) => <ReportTable key={i} t={t} kind={kind} />)
        )
      ) : null}
    </div>
  );
}

function ReportTable({ t, kind }: { t: Table; kind: string }) {
  const [first, ...rest] = t.columns;
  const link = (row: Record<string, any>) => (row.id && (kind === 'pending-approvals' || kind === 'cancelled') ? `/orders/${row.id}` : null);
  return (
    <section className="mt-4">
      {t.title && <h2 className="h-section mb-2">{t.title}</h2>}
      {/* phone: one card per row */}
      <ul className="space-y-2 md:hidden">
        {t.rows.map((row, i) => {
          const href = link(row);
          const body = (
            <>
              <p className="font-medium">{cell(row[first.key], first.type) || '—'}</p>
              <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs">
                {rest.map((c) => (
                  <div key={c.key} className="contents">
                    <dt className="text-ink-muted">{c.label}</dt>
                    <dd className={clsx(right(c.type) && 'tabular-nums')}>{cell(row[c.key], c.type) || '—'}</dd>
                  </div>
                ))}
              </dl>
            </>
          );
          return (
            <li key={i} className="card p-3 text-sm">
              {href ? <Link href={href}>{body}</Link> : body}
            </li>
          );
        })}
        {t.total && (
          <li className="card border-navy-200 bg-navy-50/50 p-3 text-sm">
            <p className="font-semibold">{t.total[first.key] ?? 'Total'}</p>
            <dl className="mt-1 grid grid-cols-2 gap-x-3 text-xs">
              {rest
                .filter((c) => t.total![c.key] != null)
                .map((c) => (
                  <div key={c.key} className="contents">
                    <dt className="text-ink-muted">{c.label}</dt>
                    <dd className="font-semibold tabular-nums">{cell(t.total![c.key], c.type)}</dd>
                  </div>
                ))}
            </dl>
          </li>
        )}
      </ul>
      {/* desktop: table */}
      <div className="card hidden overflow-x-auto md:block">
        <table className="w-full text-sm">
          <thead className="bg-navy-50/60 text-left text-xs text-ink-muted">
            <tr>
              {t.columns.map((c) => (
                <th key={c.key} className={clsx('px-3 py-2', right(c.type) && 'text-right')}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {t.rows.map((row, i) => {
              const href = link(row);
              return (
                <tr key={i} className="border-t border-line align-top">
                  {t.columns.map((c, j) => (
                    <td key={c.key} className={clsx('px-3 py-2', right(c.type) && 'whitespace-nowrap text-right tabular-nums', c.type === 'date' && 'whitespace-nowrap')}>
                      {j === 0 && href ? (
                        <Link href={href} className="text-navy-700 underline-offset-2 hover:underline">
                          {cell(row[c.key], c.type)}
                        </Link>
                      ) : (
                        cell(row[c.key], c.type)
                      )}
                    </td>
                  ))}
                </tr>
              );
            })}
            {t.total && (
              <tr className="border-t-2 border-navy-700 font-semibold">
                {t.columns.map((c, j) => (
                  <td key={c.key} className={clsx('px-3 py-2', right(c.type) && 'whitespace-nowrap text-right tabular-nums')}>
                    {j === 0 ? (t.total![c.key] ?? 'Total') : cell(t.total![c.key], c.type)}
                  </td>
                ))}
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {t.note && <p className="help mt-2">{t.note}</p>}
    </section>
  );
}
