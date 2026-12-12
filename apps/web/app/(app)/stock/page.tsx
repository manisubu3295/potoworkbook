'use client';
import clsx from 'clsx';
import { FileDown, FileSpreadsheet, PackageMinus, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useMemo, useState } from 'react';
import useSWR from 'swr';
import { displayDate, toLocalIso } from '@pow/core';
import { api, fetcher } from '@/lib/api';
import { useSession } from '@/lib/session';
import { useToast } from '@/components/toast';
import { inr } from '@/components/review/model';
import { Button, EmptyState, Field, Modal, NumberInput, PageHeader, SearchSelect, Skeleton } from '@/components/ui';

interface Row {
  key: string;
  item: string;
  unit: string | null;
  opening: number;
  received: number;
  issued: number;
  closing: number;
  lastRate: number | null;
  value: number | null;
}
interface Stock {
  site: { id: string; name: string; district: string };
  rows: Row[];
  totalValue: number;
}
interface Move {
  date: string;
  kind: 'IN' | 'OUT';
  qty: number;
  balance: number;
  ref: string;
  party: string | null;
  issueId?: string;
  orderId?: string;
  cancelled?: { at: string; reason: string | null } | null;
}

const q3 = (n: number) => (Math.round(n * 1000) / 1000).toLocaleString('en-IN', { maximumFractionDigits: 3 });
const qs = (o: Record<string, string | undefined>) => new URLSearchParams(Object.entries(o).filter(([, v]) => v) as [string, string][]).toString();

export default function StockPage() {
  return (
    <Suspense>
      <StockRegister />
    </Suspense>
  );
}

function StockRegister() {
  const params = useSearchParams();
  const router = useRouter();
  const { can } = useSession();
  const siteId = params.get('site') ?? '';
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [item, setItem] = useState('');
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [issuing, setIssuing] = useState(false);
  const { data: sites } = useSWR<{ id: string; name: string }[]>('/sites', fetcher);
  const siteOptions = useMemo(() => (sites ?? []).map((s) => ({ value: s.id, label: s.name })), [sites]);
  const filter = { siteId, from, to, item: item.trim() };
  const { data, error, mutate, isLoading } = useSWR<Stock>(siteId ? `/stock?${qs(filter)}` : null, fetcher, { keepPreviousData: true });
  const canIssue = can('upload');
  const inStock = (data?.rows ?? []).filter((r) => r.closing > 0);

  return (
    <div className="mx-auto max-w-6xl pb-24">
      <PageHeader
        title="Stock register"
        subtitle="What came in (approved orders), what was given out, and what is left at each site."
        actions={
          <div className="flex flex-wrap gap-2">
            {siteId && (
              <>
              {canIssue && (
                <Button onClick={() => setIssuing(true)} disabled={!inStock.length}>
                  <PackageMinus className="h-4 w-4" /> Issue items
                </Button>
              )}
              <a className="btn-secondary min-h-[44px]" href={`/api/stock/report.pdf?${qs(filter)}`} target="_blank" rel="noreferrer">
                <FileDown className="h-4 w-4" /> PDF
              </a>
              <a className="btn-secondary min-h-[44px]" href={`/api/stock/export.xlsx?${qs(filter)}`}>
                <FileSpreadsheet className="h-4 w-4" /> Excel
              </a>
              </>
            )}
            <a
              className="btn-secondary min-h-[44px]"
              href={`/api/stock/details.xlsx?${qs({ siteId, from, to })}`}
              title={siteId ? 'Every item bought at this site, for the dates chosen' : 'Every item bought at all sites, for the dates chosen'}
            >
              <FileSpreadsheet className="h-4 w-4" /> {siteId ? 'Stock details' : 'Stock details, all sites'}
            </a>
          </div>
        }
      />

      <section className="card mb-4 grid gap-3 p-4 sm:grid-cols-4">
        <Field label="Site" className="sm:col-span-2">
          <SearchSelect value={siteId} onChange={(v) => router.replace(`/stock${v ? `?site=${v}` : ''}`)} options={siteOptions} placeholder="Pick a site" ariaLabel="Site" />
        </Field>
        <Field label="From">
          <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label="To">
          <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </Field>
        <Field label="Item" className="sm:col-span-4">
          <input className="input" placeholder="Search an item, for example cement" value={item} onChange={(e) => setItem(e.target.value)} />
        </Field>
      </section>

      {!siteId ? (
        <EmptyState title="Pick a site" body="The stock register is kept per site. To download what arrived at every site, choose the dates and tap “Stock details, all sites”." />
      ) : error ? (
        <EmptyState title="Could not load the stock" body={error.message} />
      ) : isLoading && !data ? (
        <Skeleton className="h-64" />
      ) : !data?.rows.length ? (
        <EmptyState title="Nothing in stock yet" body="Items come in when an order for this site is approved." />
      ) : (
        <>
          {/* phone: cards */}
          <ul className="space-y-2 sm:hidden">
            {data.rows.map((r) => (
              <li key={r.key}>
                <button className="card w-full p-3 text-left" onClick={() => setOpenKey(r.key)}>
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-medium">{r.item}</span>
                    <span className={clsx('shrink-0 font-semibold tabular-nums', r.closing <= 0 && 'text-ink-muted')}>
                      {q3(r.closing)} {r.unit ?? ''}
                    </span>
                  </div>
                  <div className="mt-1 text-xs text-ink-muted">
                    In {q3(r.received)} · Out {q3(r.issued)}
                    {r.opening ? ` · Opening ${q3(r.opening)}` : ''}
                    {r.value != null ? ` · ${inr(r.value)}` : ''}
                  </div>
                </button>
              </li>
            ))}
          </ul>
          {/* desktop: table */}
          <div className="card hidden overflow-x-auto sm:block">
            <table className="w-full text-sm">
              <thead className="bg-navy-50/60 text-left text-xs text-ink-muted">
                <tr>
                  <th className="px-3 py-2">Item</th>
                  <th className="px-3 py-2">Unit</th>
                  <th className="px-3 py-2 text-right">Opening</th>
                  <th className="px-3 py-2 text-right">Received</th>
                  <th className="px-3 py-2 text-right">Issued</th>
                  <th className="px-3 py-2 text-right">Balance</th>
                  <th className="px-3 py-2 text-right">Value</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.key} className="cursor-pointer border-t border-line hover:bg-navy-50/40" onClick={() => setOpenKey(r.key)}>
                    <td className="px-3 py-2 font-medium">{r.item}</td>
                    <td className="px-3 py-2">{r.unit}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{q3(r.opening)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{q3(r.received)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{q3(r.issued)}</td>
                    <td className={clsx('px-3 py-2 text-right font-semibold tabular-nums', r.closing <= 0 && 'text-ink-muted')}>{q3(r.closing)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{r.value != null ? inr(r.value) : ''}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-line font-semibold">
                  <td className="px-3 py-2" colSpan={6}>
                    Stock value (last purchase rate, before GST)
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{inr(data.totalValue)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </>
      )}

      {openKey && siteId && <Movements siteId={siteId} itemKey={openKey} onClose={() => setOpenKey(null)} onChanged={() => mutate()} />}
      {issuing && data && (
        <IssueForm
          siteId={siteId}
          rows={inStock}
          onClose={() => setIssuing(false)}
          onDone={() => {
            setIssuing(false);
            mutate();
          }}
        />
      )}
    </div>
  );
}

function Movements({ siteId, itemKey, onClose, onChanged }: { siteId: string; itemKey: string; onClose: () => void; onChanged: () => void }) {
  const toast = useToast();
  const { me } = useSession();
  const { data, mutate } = useSWR<{ item: string; unit: string | null; balance: number; moves: Move[] }>(`/stock/movements?${qs({ siteId, key: itemKey })}`, fetcher);
  const [cancelId, setCancelId] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  async function cancel() {
    setBusy(true);
    try {
      await api(`/stock/issues/${cancelId}/cancel`, { method: 'POST', json: { reason } });
      toast.ok('Entry cancelled. It stays in the register, struck through.');
      setCancelId(null);
      setReason('');
      mutate();
      onChanged();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open onClose={onClose} title={data ? `${data.item} · ${q3(data.balance)} ${data.unit ?? ''} in stock` : 'Item'}>
      {!data ? (
        <Skeleton className="h-40" />
      ) : (
        <ul className="divide-y divide-line">
          {data.moves.map((m, i) => (
            <li key={i} className={clsx('py-2 text-sm', m.cancelled && 'opacity-60')}>
              <div className="flex items-start justify-between gap-2">
                <span className={clsx(m.cancelled && 'line-through')}>
                  <span className={clsx('mr-2 rounded px-1.5 py-0.5 text-xs font-semibold', m.kind === 'IN' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-800')}>
                    {m.kind === 'IN' ? 'In' : 'Out'}
                  </span>
                  {q3(Math.abs(m.qty))} {data.unit ?? ''} · {displayDate(m.date)}
                </span>
                <span className="shrink-0 text-xs text-ink-muted">Bal. {q3(m.balance)}</span>
              </div>
              <div className="mt-0.5 text-xs text-ink-muted">
                {[m.party, m.ref].filter(Boolean).join(' · ')}
                {m.orderId && (
                  <>
                    {' · '}
                    <Link className="underline" href={`/orders/${m.orderId}`}>
                      order
                    </Link>
                  </>
                )}
                {m.cancelled && ` · Cancelled: ${m.cancelled.reason ?? ''}`}
              </div>
              {m.issueId && !m.cancelled && (me?.role !== 'VIEWER') && (
                <button className="mt-1 text-xs font-medium text-danger underline" onClick={() => setCancelId(m.issueId!)}>
                  Cancel this entry
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {cancelId && (
        <div className="mt-3 rounded-lg border border-line p-3">
          <Field label="Why is it cancelled?" help="For example: wrong quantity typed.">
            <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
          </Field>
          <div className="mt-2 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setCancelId(null)}>
              <X className="h-4 w-4" /> Keep it
            </Button>
            <Button variant="danger" loading={busy} disabled={reason.trim().length < 3} onClick={cancel}>
              Cancel entry
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function IssueForm({ siteId, rows, onClose, onDone }: { siteId: string; rows: Row[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [lines, setLines] = useState<{ key: string; qty: number | null }[]>([{ key: '', qty: null }]);
  const [date, setDate] = useState(toLocalIso(new Date()));
  const [issuedTo, setIssuedTo] = useState('');
  const [purpose, setPurpose] = useState('');
  const [busy, setBusy] = useState(false);
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const options = rows.map((r) => ({ value: r.key, label: `${r.item} (${q3(r.closing)} ${r.unit ?? ''} left)` }));
  const ok = lines.some((l) => l.key && (l.qty ?? 0) > 0) && lines.every((l) => !l.key || ((l.qty ?? 0) > 0 && (l.qty ?? 0) <= (byKey.get(l.key)?.closing ?? 0)));
  async function save() {
    setBusy(true);
    try {
      await api('/stock/issues', { method: 'POST', json: { siteId, date, issuedTo, purpose, lines: lines.filter((l) => l.key && l.qty) } });
      toast.ok('Items issued.');
      onDone();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      open
      onClose={onClose}
      title="Issue items"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={busy} disabled={!ok} onClick={save}>
            Save issue
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {lines.map((l, i) => {
          const r = byKey.get(l.key);
          const over = r && (l.qty ?? 0) > r.closing;
          return (
            <div key={i} className="grid grid-cols-[1fr_7rem_auto] items-end gap-2">
              <Field label={i === 0 ? 'Item' : ''}>
                <SearchSelect value={l.key} onChange={(v) => setLines(lines.map((x, j) => (j === i ? { ...x, key: v } : x)))} options={options} placeholder="Pick an item" ariaLabel={`Item ${i + 1}`} />
              </Field>
              <Field label={i === 0 ? `Qty${r?.unit ? ` (${r.unit})` : ''}` : ''}>
                <NumberInput decimals={3} value={l.qty} attention={!!over} onChange={(v) => setLines(lines.map((x, j) => (j === i ? { ...x, qty: v } : x)))} aria-label={`Quantity ${i + 1}`} />
              </Field>
              <Button variant="ghost" aria-label="Remove line" disabled={lines.length === 1} onClick={() => setLines(lines.filter((_, j) => j !== i))}>
                <X className="h-4 w-4" />
              </Button>
              {over && <p className="col-span-3 -mt-1 text-xs text-danger">Only {q3(r!.closing)} {r!.unit ?? ''} left.</p>}
            </div>
          );
        })}
        <Button variant="ghost" onClick={() => setLines([...lines, { key: '', qty: null }])}>
          + Add another item
        </Button>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Date">
            <input className="input" type="date" max={toLocalIso(new Date())} value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Given to" help="Contractor, mason, team">
            <input className="input" value={issuedTo} onChange={(e) => setIssuedTo(e.target.value)} />
          </Field>
          <Field label="For" help="Work or block">
            <input className="input" value={purpose} onChange={(e) => setPurpose(e.target.value)} />
          </Field>
        </div>
      </div>
    </Modal>
  );
}
