'use client';
import clsx from 'clsx';
import { BookOpen, ChevronRight, FileDown, FileSpreadsheet, Files, Loader2, Pencil, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useState } from 'react';
import useSWR from 'swr';
import { displayDate } from '@pow/core';
import { api, fetcher } from '@/lib/api';
import { useFy } from '@/lib/fy';
import { useSession } from '@/lib/session';
import { useToast } from '@/components/toast';
import { inr } from '@/components/review/model';
import { Button, EmptyState, Field, Modal, SearchSelect, Skeleton } from '@/components/ui';

interface Row {
  id: string;
  orderId: string;
  billId: string | null;
  date: string;
  site: string;
  district: string;
  vendorName: string | null;
  billNo: string | null;
  poNumber: string;
  item: string;
  hsn: string | null;
  unit: string | null;
  qty: number | null;
  rate: number | null;
  gstRate: number | null;
  taxable: number;
  gstAmount: number;
  total: number;
  category: string | null;
  remarks: string | null;
  isAdjustment: boolean;
}
interface ListResponse {
  rows: Row[];
  count: number;
  page: number;
  pageSize: number;
  totals: { taxable: number; gstAmount: number; total: number };
  categories: string[];
}
interface GroupTotal {
  key: string;
  rows: number;
  taxable: number;
  gstAmount: number;
  total: number;
}

type Filters = { fy: string; siteId: string; vendor: string; item: string; category: string; from: string; to: string; orderId: string };
const EMPTY: Filters = { fy: '', siteId: '', vendor: '', item: '', category: '', from: '', to: '', orderId: '' };

const qs = (f: Partial<Filters> & Record<string, string | number | undefined>) =>
  new URLSearchParams(Object.entries(f).filter(([, v]) => v !== '' && v != null) as [string, string][]).toString();

export default function WorkbookPage() {
  return (
    <Suspense fallback={<Skeleton className="h-96" />}>
      <Workbook />
    </Suspense>
  );
}

/** S18 Workbook: the inward item register made from approved orders. Filter, total, export, report. */
function Workbook() {
  const params = useSearchParams();
  const router = useRouter();
  const { fy: myFy, years } = useFy();
  const { can } = useSession();
  const [f, setF] = useState<Filters>(() => ({ ...EMPTY, siteId: params.get('siteId') ?? '', orderId: params.get('orderId') ?? '', fy: params.get('fy') ?? '' }));
  const [typed, setTyped] = useState({ vendor: '', item: '' });
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<'date-desc' | 'date-asc'>('date-desc');
  const [tab, setTab] = useState<'rows' | 'site' | 'vendor' | 'item' | 'category'>('rows');
  const [edit, setEdit] = useState<Row | null>(null);
  const [bulk, setBulk] = useState(false);

  // the year chosen on entry is the default filter (unless a single order is shown)
  useEffect(() => {
    if (!f.fy && !f.orderId && myFy) setF((x) => ({ ...x, fy: myFy }));
  }, [myFy]); // eslint-disable-line react-hooks/exhaustive-deps
  // type-ahead filters settle before they query
  useEffect(() => {
    const t = setTimeout(() => setF((x) => (x.vendor === typed.vendor && x.item === typed.item ? x : { ...x, ...typed })), 350);
    return () => clearTimeout(t);
  }, [typed]);
  useEffect(() => setPage(1), [f]);

  const query = qs({ ...f });
  const { data, error, mutate, isLoading } = useSWR<ListResponse>(`/workbook?${qs({ ...f, page, pageSize: 50, ...(sort === 'date-asc' ? { sort } : {}) })}`, fetcher, { keepPreviousData: true });
  const { data: groups } = useSWR<{ totals: GroupTotal[] }>(tab !== 'rows' ? `/workbook/totals?${qs({ ...f, by: tab })}` : null, fetcher);
  const { data: sites } = useSWR<{ id: string; name: string }[]>('/sites', fetcher);
  const siteOptions = useMemo(() => [{ value: '', label: 'All sites' }, ...(sites ?? []).map((s) => ({ value: s.id, label: s.name }))], [sites]);
  const pages = data ? Math.max(1, Math.ceil(data.count / data.pageSize)) : 1;
  const active = Object.entries(f).filter(([k, v]) => v && k !== 'fy').length;

  return (
    <div className="mx-auto max-w-6xl pb-24">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="h-page">Purchase Register</h1>
          <p className="text-sm text-ink-muted">Every item from approved orders.</p>
        </div>
        <details className="relative">
          <summary className="btn-primary min-h-[44px] cursor-pointer list-none">
            <FileDown className="h-4 w-4" /> Download
          </summary>
          <div className="absolute right-0 z-20 mt-2 w-72 overflow-hidden rounded-xl border border-line bg-white shadow-lift">
            <p className="px-4 pt-3 text-xs font-semibold uppercase tracking-wide text-ink-muted">Workbook (what you see below)</p>
            <a href={`/api/workbook/report.pdf?${query}`} target="_blank" rel="noreferrer" className="flex min-h-[44px] items-center gap-2 px-4 hover:bg-navy-50">
              <FileDown className="h-4 w-4" /> PDF
            </a>
            <a href={`/api/workbook/export.xlsx?${query}`} className="flex min-h-[44px] items-center gap-2 px-4 hover:bg-navy-50">
              <FileSpreadsheet className="h-4 w-4" /> Excel
            </a>
            <p className="border-t border-line px-4 pt-3 text-xs font-semibold uppercase tracking-wide text-ink-muted">Everything: bills, quotations, orders, workbook</p>
            <a href={`/api/purchase-files/export.pdf?${qs({ fy: f.fy, from: f.from, to: f.to, siteId: f.siteId })}`} target="_blank" rel="noreferrer" className="flex min-h-[44px] items-center gap-2 px-4 hover:bg-navy-50">
              <FileDown className="h-4 w-4" /> PDF
            </a>
            <a href={`/api/purchase-files/export.xlsx?${qs({ fy: f.fy, from: f.from, to: f.to, siteId: f.siteId })}`} className="flex min-h-[44px] items-center gap-2 px-4 hover:bg-navy-50">
              <FileSpreadsheet className="h-4 w-4" /> Excel
            </a>
            <button onClick={() => setBulk(true)} className="flex min-h-[44px] w-full items-center gap-2 border-t border-line px-4 text-left hover:bg-navy-50">
              <Files className="h-4 w-4" /> Full files for many orders…
            </button>
          </div>
        </details>
      </div>

      {/* filters */}
      <section className="card mt-4 grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4" aria-label="Filters">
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
        <Field label="Site">
          <SearchSelect value={f.siteId} onChange={(v) => setF({ ...f, siteId: v })} options={siteOptions} placeholder="All sites" ariaLabel="Site" />
        </Field>
        <Field label="Item">
          <input className="input" placeholder="e.g. cement" value={typed.item} onChange={(e) => setTyped({ ...typed, item: e.target.value })} />
        </Field>
        <Field label="Order by">
          <select className="input" value={sort} onChange={(e) => (setSort(e.target.value as typeof sort), setPage(1))}>
            <option value="date-desc">Date, newest first</option>
            <option value="date-asc">Date, oldest first</option>
          </select>
        </Field>
        <details className="group sm:col-span-2 lg:col-span-4" open={!!(f.vendor || f.category || f.from || f.to)}>
          <summary className="inline-flex min-h-[40px] cursor-pointer list-none items-center gap-1 text-sm font-medium text-navy-700">
            <ChevronRight className="h-4 w-4 transition group-open:rotate-90" /> More filters (shop, category, dates)
          </summary>
          <div className="mt-2 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Shop">
          <input className="input" placeholder="Any" value={typed.vendor} onChange={(e) => setTyped({ ...typed, vendor: e.target.value })} />
        </Field>
        <Field label="Category">
          <select className="input" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
            <option value="">All</option>
            {(data?.categories ?? []).map((c) => (
              <option key={c}>{c}</option>
            ))}
            <option value="(none)">No category</option>
          </select>
        </Field>
        <Field label="From">
          <input type="date" className="input" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />
        </Field>
        <Field label="To">
          <input type="date" className="input" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />
        </Field>
          </div>
        </details>
        <div className="flex items-end">
          {(active > 0 || f.fy) && (
            <Button
              variant="ghost"
              className="w-full"
              onClick={() => {
                setTyped({ vendor: '', item: '' });
                setF({ ...EMPTY });
                router.replace('/workbook');
              }}
            >
              <X className="h-4 w-4" /> Clear filters
            </Button>
          )}
        </div>
      </section>
      {f.orderId && (
        <p className="mt-3 flex items-center gap-2 rounded-lg border border-navy-200 bg-navy-50 px-3 py-2 text-sm">
          Showing the entries of one order.
          <Link href={`/orders/${f.orderId}`} className="font-semibold text-navy-800 underline">
            Open the order
          </Link>
        </p>
      )}

      {/* totals strip */}
      <div className="mt-4 grid grid-cols-3 gap-2 text-center sm:gap-3">
        {[
          ['Before GST', data?.totals.taxable],
          ['GST', data?.totals.gstAmount],
          ['Total', data?.totals.total],
        ].map(([k, v]) => (
          <div key={k as string} className="card px-2 py-3">
            <p className="text-xs text-ink-muted">{k}</p>
            <p className="whitespace-nowrap text-[13px] font-semibold tabular-nums min-[400px]:text-base sm:text-lg">{v == null ? "—" : inr(v as number)}</p>
          </div>
        ))}
      </div>

      <div role="tablist" aria-label="View" className="mt-4 flex gap-1 overflow-x-auto rounded-lg bg-navy-50/70 p-1 text-sm">
        {(
          [
            ['rows', 'Entries'],
            ['site', 'By site'],
            ['vendor', 'By shop'],
            ['item', 'By item'],
            ['category', 'By category'],
          ] as const
        ).map(([k, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={clsx('min-h-[40px] shrink-0 rounded-md px-3', tab === k ? 'bg-white font-semibold text-navy-800 shadow-card' : 'text-ink-muted')}>
            {label}
          </button>
        ))}
      </div>

      {error && <p className="mt-4 rounded-lg border border-danger/30 bg-danger-bg px-3 py-2 text-sm text-danger">{error.message}</p>}

      {tab !== 'rows' ? (
        <section className="card mt-3 overflow-hidden">
          {!groups ? (
            <Skeleton className="h-40" />
          ) : !groups.totals.length ? (
            <p className="help p-4">No entries match.</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="bg-navy-50/60 text-left text-xs text-ink-muted">
                <tr>
                  <th className="px-3 py-2">{tab === 'site' ? 'Site' : tab === 'vendor' ? 'Shop' : tab === 'item' ? 'Item' : 'Category'}</th>
                  <th className="px-3 py-2 text-right">Rows</th>
                  <th className="hidden px-3 py-2 text-right sm:table-cell">Taxable</th>
                  <th className="hidden px-3 py-2 text-right sm:table-cell">GST</th>
                  <th className="px-3 py-2 text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {groups.totals.map((g) => (
                  <tr key={g.key} className="border-t border-line">
                    <td className="px-3 py-2">{g.key}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{g.rows}</td>
                    <td className="hidden px-3 py-2 text-right tabular-nums sm:table-cell">{inr(g.taxable)}</td>
                    <td className="hidden px-3 py-2 text-right tabular-nums sm:table-cell">{inr(g.gstAmount)}</td>
                    <td className="px-3 py-2 text-right font-semibold tabular-nums">{inr(g.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      ) : !data && isLoading ? (
        <Skeleton className="mt-3 h-72" />
      ) : !data?.rows.length ? (
        <div className="mt-3">
          <EmptyState
            icon={<BookOpen className="h-6 w-6" />}
            title={active || f.fy ? 'No entries match these filters' : 'The workbook is empty'}
            body={active || f.fy ? 'Try another year or clear a filter.' : 'Lines are added here automatically when a purchase or work order is approved.'}
          />
        </div>
      ) : (
        <>
          {/* phone: cards */}
          <ul className="mt-3 space-y-2 md:hidden">
            {data.rows.map((r) => (
              <li key={r.id} className={clsx('card p-3', r.isAdjustment && 'border-attention-ring bg-attention-bg/40')}>
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{r.item}</p>
                    <p className="text-xs text-ink-muted">
                      {displayDate(r.date)} · {r.site} · {r.vendorName ?? '—'}
                    </p>
                    <p className="text-xs text-ink-muted">
                      {r.qty != null ? `${r.qty} ${r.unit ?? ''} × ${r.rate != null ? inr(r.rate) : '—'}` : 'Lump sum'} · GST {r.gstRate ?? 0}%
                    </p>
                    <p className="mt-1 text-xs">
                      <Link href={`/orders/${r.orderId}`} className="text-navy-700 underline-offset-2 hover:underline">
                        {r.poNumber}
                      </Link>
                      {r.billNo ? ` · bill ${r.billNo}` : ''}
                      {r.category ? <span className="chip ml-2 bg-navy-50 text-navy-700">{r.category}</span> : null}
                    </p>
                    {r.isAdjustment && <p className="mt-1 text-xs text-attention">Adjusting entry{r.remarks ? `: ${r.remarks}` : ''}</p>}
                    {!r.isAdjustment && r.remarks && <p className="mt-1 text-xs text-ink-muted">{r.remarks}</p>}
                  </div>
                  <div className="text-right">
                    <p className="font-semibold tabular-nums">{inr(r.total)}</p>
                    {can('createDraft') && (
                      <button aria-label={`Edit category and remarks of ${r.item}`} className="mt-1 rounded-lg p-2.5 text-ink-muted hover:text-navy-800" onClick={() => setEdit(r)}>
                        <Pencil className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>

          {/* desktop: table */}
          <div className="card mt-3 hidden overflow-x-auto md:block">
            <table className="w-full text-sm">
              <thead className="bg-navy-50/60 text-left text-xs text-ink-muted">
                <tr>
                  <th className="px-3 py-2">Date</th>
                  <th className="px-3 py-2">Site</th>
                  <th className="px-3 py-2">Store</th>
                  <th className="px-3 py-2">Order / bill</th>
                  <th className="px-3 py-2">Item</th>
                  <th className="px-3 py-2 text-right">Qty</th>
                  <th className="px-3 py-2 text-right">Rate</th>
                  <th className="px-3 py-2 text-right">GST</th>
                  <th className="px-3 py-2 text-right">Total</th>
                  <th className="px-3 py-2">Category</th>
                  <th className="px-1 py-2" aria-label="Edit" />
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.id} className={clsx('border-t border-line align-top', r.isAdjustment && 'bg-attention-bg/50')}>
                    <td className="whitespace-nowrap px-3 py-2">{displayDate(r.date)}</td>
                    <td className="px-3 py-2">{r.site}</td>
                    <td className="px-3 py-2">{r.vendorName ?? '—'}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      <Link href={`/orders/${r.orderId}`} className="text-navy-700 underline-offset-2 hover:underline">
                        {r.poNumber}
                      </Link>
                      {r.billNo && <div className="text-xs text-ink-muted">bill {r.billNo}</div>}
                    </td>
                    <td className="px-3 py-2">
                      {r.item}
                      {r.hsn && <span className="text-xs text-ink-muted"> · HSN {r.hsn}</span>}
                      {r.isAdjustment && <div className="text-xs text-attention">Adjusting entry{r.remarks ? `: ${r.remarks}` : ''}</div>}
                      {!r.isAdjustment && r.remarks && <div className="text-xs text-ink-muted">{r.remarks}</div>}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{r.qty != null ? `${r.qty} ${r.unit ?? ''}` : '—'}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{r.rate != null ? inr(r.rate) : '—'}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                      {inr(r.gstAmount)}
                      <div className="text-xs text-ink-muted">{r.gstRate ?? 0}%</div>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right font-semibold tabular-nums">{inr(r.total)}</td>
                    <td className="px-3 py-2">{r.category ?? <span className="text-ink-faint">—</span>}</td>
                    <td className="px-1 py-1">
                      {can('createDraft') && (
                        <button aria-label={`Edit category and remarks of ${r.item}`} className="rounded-lg p-2.5 text-ink-muted hover:text-navy-800" onClick={() => setEdit(r)}>
                          <Pencil className="h-4 w-4" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mt-3 flex items-center justify-between text-sm">
            <span className="text-ink-muted">
              {data.count} entr{data.count === 1 ? 'y' : 'ies'}
            </span>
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

      {edit && <EditRow row={edit} categories={data?.categories ?? []} onClose={() => setEdit(null)} onSaved={() => mutate()} />}
      {bulk && <BulkExport filters={f} siteName={siteOptions.find((s) => s.value === f.siteId)?.label} onClose={() => setBulk(false)} />}
    </div>
  );
}

function EditRow({ row, categories, onClose, onSaved }: { row: Row; categories: string[]; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [category, setCategory] = useState(row.category ?? '');
  const [remarks, setRemarks] = useState(row.remarks ?? '');
  const [busy, setBusy] = useState(false);
  const save = async (values: { category: string | null; remarks: string | null }, undo?: boolean) => {
    await api(`/workbook/${row.id}`, { method: 'PUT', json: values });
    onSaved();
    if (!undo)
      toast.ok('Saved', {
        undo: async () => {
          await save({ category: row.category, remarks: row.remarks }, true);
        },
      });
  };
  return (
    <Modal
      open
      onClose={onClose}
      title="Category and remarks"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await save({ category: category.trim() || null, remarks: remarks.trim() || null });
                onClose();
              } catch (e) {
                toast.error(e);
              } finally {
                setBusy(false);
              }
            }}
          >
            Save
          </Button>
        </>
      }
    >
      <p className="mb-3 text-sm text-ink-muted">
        {row.item} · {row.poNumber}. Amounts follow the approved order; to change them, amend the order.
      </p>
      <Field label="Category" help="e.g. Civil, Electrical, Plumbing, Machine hire">
        <input className="input" list="wb-categories" value={category} onChange={(e) => setCategory(e.target.value)} autoFocus />
        <datalist id="wb-categories">
          {categories.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
      </Field>
      <Field label="Remarks" className="mt-3">
        <textarea className="input min-h-[64px]" value={remarks} onChange={(e) => setRemarks(e.target.value)} />
      </Field>
    </Modal>
  );
}

/** Several purchase files in one PDF, made in the background. */
function BulkExport({ filters, siteName, onClose }: { filters: Filters; siteName?: string; onClose: () => void }) {
  const toast = useToast();
  const [form, setForm] = useState({ from: filters.from, to: filters.to, vendor: filters.vendor });
  const [job, setJob] = useState<{ id: string; orders: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const { data: status } = useSWR<{ status: string; error: string | null }>(job ? `/exports/${job.id}` : null, fetcher, {
    refreshInterval: (d) => (d && (d.status === 'DONE' || d.status === 'FAILED') ? 0 : 1500),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title="Full files for many orders"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          {!job && (
            <Button
              loading={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  setJob(await api<{ id: string; orders: number }>('/purchase-files/bulk', { method: 'POST', json: { ...form, siteId: filters.siteId || undefined } }));
                } catch (e) {
                  toast.error(e);
                } finally {
                  setBusy(false);
                }
              }}
            >
              <Files className="h-4 w-4" /> Make one PDF
            </Button>
          )}
          {status?.status === 'DONE' && job && (
            <a href={`/api/exports/${job.id}/download`} className="btn-primary">
              <FileDown className="h-4 w-4" /> Download
            </a>
          )}
        </>
      }
    >
      <p className="mb-3 text-sm text-ink-muted">One PDF with each approved order and its quotation, bill and workbook rows. Up to 100 orders.</p>
      {siteName && filters.siteId && <p className="mb-3 text-sm">Site: {siteName}</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Order date from">
          <input type="date" className="input" value={form.from} disabled={!!job} onChange={(e) => setForm({ ...form, from: e.target.value })} />
        </Field>
        <Field label="Order date to">
          <input type="date" className="input" value={form.to} disabled={!!job} onChange={(e) => setForm({ ...form, to: e.target.value })} />
        </Field>
        <Field label="Shop" className="sm:col-span-2">
          <input className="input" placeholder="Any" value={form.vendor} disabled={!!job} onChange={(e) => setForm({ ...form, vendor: e.target.value })} />
        </Field>
      </div>
      {job && (
        <p className="mt-4 flex items-center gap-2 text-sm">
          {status?.status === 'DONE' ? (
            <>Ready: {job.orders} order{job.orders === 1 ? '' : 's'}.</>
          ) : status?.status === 'FAILED' ? (
            <span className="text-danger">It could not be made: {status.error}</span>
          ) : (
            <>
              <Loader2 className="h-4 w-4 animate-spin text-navy-700" /> Making the PDF for {job.orders} order{job.orders === 1 ? '' : 's'}… You can close this and come back.
            </>
          )}
        </p>
      )}
    </Modal>
  );
}
