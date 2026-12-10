'use client';
import clsx from 'clsx';
import { ChevronLeft, Eye, FileDown, Lock, Pencil, Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import useSWR from 'swr';
import { displayDate, toLocalIso } from '@pow/core';
import type { EntityQuotationContent, EstimateHeader } from '@pow/core';
import { api, fetcher } from '@/lib/api';
import { saveLabel, useAutosave } from '@/lib/autosave';
import { useSession } from '@/lib/session';
import { useToast } from '@/components/toast';
import { DocEditor, totalsOf } from '@/components/doc/DocEditor';
import { inr } from '@/components/review/model';
import { Button, EmptyState, Field, Skeleton } from '@/components/ui';

interface EstimateResponse {
  id: string;
  number: string | null;
  title: string;
  createdAt: string;
  content: EntityQuotationContent;
  editable: boolean;
  label: string;
  order: { id: string; type: 'PO' | 'WO'; status: string; number: string | null; revision: number } | null;
  billId: string | null;
  defaultHeader: EstimateHeader | null;
}

export default function EstimatePage() {
  const { id } = useParams<{ id: string }>();
  const { data, error } = useSWR<EstimateResponse>(`/estimates/${id}`, fetcher, { revalidateOnFocus: false });
  if (error) return <EmptyState title="Estimate not found" body={error.message} action={<Link href="/orders" className="btn-secondary">Back to orders</Link>} />;
  if (!data) return <Skeleton className="h-96" />;
  return <EstimateEditor key={data.id} e={data} />;
}

/** Internal Estimate / Rate Statement: own letterhead, true creation date, "Internal, not a vendor quotation". */
function EstimateEditor({ e }: { e: EstimateResponse }) {
  const toast = useToast();
  const { me } = useSession();
  const [c, setC0] = useState<EntityQuotationContent>(e.content);
  const [view, setView] = useState<'edit' | 'preview'>(e.editable ? 'edit' : 'preview');
  const [previewKey, setPreviewKey] = useState(0);
  const save = useAutosave<EntityQuotationContent>(`estimate:${e.id}`, `/estimates/${e.id}`, (content) => ({ content }), c, e.editable, () => setPreviewKey((k) => k + 1));
  const setC = (patch: Partial<EntityQuotationContent>) => {
    save.markDirty();
    setC0((x) => ({ ...x, ...patch }));
  };
  const editable = e.editable;
  const madeIso = toLocalIso(new Date(e.createdAt));
  const totals = totalsOf(c as any);
  const orderNo = e.order ? (e.order.number ? `${e.order.number}${e.order.revision ? `-R${e.order.revision}` : ''}` : `the ${e.order.type} draft`) : 'the purchase';
  const back = e.order ? `/orders/${e.order.id}` : `/purchases/${e.billId}`;

  return (
    <div className="mx-auto max-w-4xl pb-32">
      <Link href={back} className="inline-flex min-h-[36px] items-center gap-1 text-sm text-ink-muted hover:text-navy-800">
        <ChevronLeft className="h-4 w-4" /> Back to {orderNo}
      </Link>
      <div className="mt-1 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm text-ink-muted">{c.title === 'RATE STATEMENT' ? 'Rate statement' : 'Internal estimate'}</p>
          <h1 className="h-page truncate tabular-nums">{e.number}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
            <span className="chip bg-navy-50 text-navy-700">{e.label.toLowerCase().replace(/^./, (x) => x.toUpperCase())}</span>
            <span className="chip bg-white text-ink-soft ring-1 ring-line">
              {c.pricing?.basis === 'MARGIN' && c.pricing.marginPct ? `Bill rate ${c.pricing.marginPct > 0 ? '+' : '−'} ${Math.abs(c.pricing.marginPct)}%` : c.pricing?.basis === 'OWN' ? 'Own rates' : 'Bill rate'}
            </span>
            {editable && <span className={clsx(save.state === 'error' ? 'text-danger' : 'text-ink-muted')}>{saveLabel(save.state)}</span>}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <div role="tablist" aria-label="View" className="flex rounded-lg bg-navy-50/70 p-1 text-sm">
            {(['edit', 'preview'] as const).map((v) => (
              <button key={v} role="tab" aria-selected={view === v} onClick={() => setView(v)} className={clsx('flex min-h-[36px] items-center gap-1.5 rounded-md px-3', view === v ? 'bg-white font-semibold text-navy-800 shadow-card' : 'text-ink-muted')}>
                {v === 'edit' ? <Pencil className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                {v === 'edit' ? (editable ? 'Edit' : 'Details') : 'Preview'}
              </button>
            ))}
          </div>
          <a href={`/api/estimates/${e.id}/pdf`} target="_blank" rel="noreferrer" className="btn-secondary min-h-[44px]">
            <FileDown className="h-4 w-4" /> PDF
          </a>
        </div>
      </div>
      {save.error && <p className="mt-3 rounded-lg border border-danger/30 bg-danger-bg px-3 py-2 text-sm text-danger">{save.error}</p>}

      {view === 'preview' ? (
        <div className="card mt-4 overflow-hidden">
          <iframe key={previewKey} title="Estimate preview" src={`/api/estimates/${e.id}/preview`} className="h-[75vh] w-full bg-white" />
        </div>
      ) : (
        <div className="mt-4 space-y-5">
          <HeaderCard e={e} c={c} setC={setC} editable={editable} isAdmin={me?.role === 'SUPER_ADMIN' || me?.role === 'ADMIN'} />
          <section className="card grid gap-3 p-4 sm:grid-cols-2" aria-label="Estimate">
            <Field label="Date">
              <input
                className="input"
                type="date"
                min={madeIso}
                value={c.estimateDate ?? madeIso}
                readOnly={!editable}
                onChange={(ev) => {
                  const v = ev.target.value;
                  if (v && v < madeIso) {
                    toast.error(`The date cannot be before ${displayDate(e.createdAt)}, the day the estimate was made.`);
                    return;
                  }
                  setC({ estimateDate: v && v !== madeIso ? v : null });
                }}
              />
            </Field>
            <Field label="For" help="Usually the site">
              <input className="input" value={c.to?.name ?? ''} readOnly={!editable} onChange={(ev) => setC({ to: { ...c.to, name: ev.target.value } })} />
            </Field>
            <Field label="Site name on the document">
              <input className="input" value={c.siteName ?? ''} readOnly={!editable} onChange={(ev) => setC({ siteName: ev.target.value || null })} />
            </Field>
            <Field label="Subject" className="sm:col-span-2">
              <input className="input" value={c.subject ?? ''} readOnly={!editable} onChange={(ev) => setC({ subject: ev.target.value || null })} />
            </Field>
            <Field label="Address under “For”" className="sm:col-span-2">
              <textarea className="input min-h-[56px]" value={c.to?.address ?? ''} readOnly={!editable} onChange={(ev) => setC({ to: { ...c.to, address: ev.target.value || null } })} />
            </Field>
            <Field label="Reference" help="Optional, for example: As per site requirement / indent no. 12">
              <input className="input" value={c.referenceText ?? ''} readOnly={!editable} onChange={(ev) => setC({ referenceText: ev.target.value || null })} />
            </Field>
            <Field label="Reference date" help="Optional. Printed after the reference; the estimate's own date above stays as made.">
              <input className="input" type="date" value={c.referenceDate ?? ''} readOnly={!editable} onChange={(ev) => setC({ referenceDate: ev.target.value || null })} />
            </Field>
          </section>

          <DocEditor value={c as any} editable={editable} userName={me?.name} onChange={(fn) => (save.markDirty(), setC0((x) => fn(x as any) as any))} onRemoved={(msg, undo) => toast.ok(msg, { undo })} />

          <section className="card space-y-3 p-4" aria-labelledby="eterms-h">
            <div className="flex items-center justify-between">
              <h2 id="eterms-h" className="h-section">
                Notes and terms
              </h2>
              {editable && (
                <Button variant="ghost" className="min-h-[40px]" onClick={() => setC({ terms: [...(c.terms ?? []), ''] })}>
                  <Plus className="h-4 w-4" /> Add term
                </Button>
              )}
            </div>
            <ol className="space-y-2">
              {(c.terms ?? []).map((t, i) => (
                <li key={i} className="flex items-start gap-2">
                  <span className="mt-3 w-5 text-xs text-ink-faint">{i + 1}.</span>
                  <textarea aria-label={`Term ${i + 1}`} className="input min-h-[44px] flex-1" rows={1} value={t} readOnly={!editable} onChange={(ev) => setC({ terms: (c.terms ?? []).map((x, j) => (j === i ? ev.target.value : x)) })} />
                  {editable && (
                    <button aria-label={`Delete term ${i + 1}`} className="mt-1 rounded-lg p-2.5 text-ink-muted hover:text-danger" onClick={() => setC({ terms: (c.terms ?? []).filter((_, j) => j !== i) })}>
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </li>
              ))}
            </ol>
            <Field label="Notes">
              <textarea className="input min-h-[64px]" value={c.notes ?? ''} readOnly={!editable} onChange={(ev) => setC({ notes: ev.target.value || null })} />
            </Field>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Signatory label">
                <input className="input" value={c.signatory?.label ?? ''} readOnly={!editable} onChange={(ev) => setC({ signatory: { ...c.signatory, label: ev.target.value } })} />
              </Field>
              <Field label="Signatory name">
                <input className="input" value={c.signatory?.name ?? ''} readOnly={!editable} onChange={(ev) => setC({ signatory: { ...c.signatory, label: c.signatory?.label ?? '', name: ev.target.value || null } })} />
              </Field>
              <Field label="Designation">
                <input className="input" value={c.signatory?.designation ?? ''} readOnly={!editable} onChange={(ev) => setC({ signatory: { ...c.signatory, label: c.signatory?.label ?? '', designation: ev.target.value || null } })} />
              </Field>
            </div>
          </section>
        </div>
      )}

      <div className="fixed inset-x-0 bottom-[64px] z-20 border-t border-line bg-white/95 px-4 py-3 backdrop-blur md:bottom-0 md:left-60">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center gap-2">
          <div className="mr-auto">
            <p className="text-xs text-ink-muted">
              Taxable {inr(totals.taxable)} · GST {inr(totals.totalTax)}
            </p>
            <p className="text-lg font-semibold tabular-nums">{inr(totals.grandTotal)}</p>
          </div>
          <Link href={back} className="btn-primary">
            {e.order ? 'Back to the order' : 'Done'}
          </Link>
        </div>
      </div>
    </div>
  );
}

const HEADER_FIELDS: { key: keyof EstimateHeader; label: string; help?: string; multi?: boolean; wide?: boolean }[] = [
  { key: 'orgName', label: 'Name', help: 'Printed large at the top', wide: true },
  { key: 'trustLine', label: 'Line under the name', help: 'For example: Managed by …', wide: true },
  { key: 'address', label: 'Address', multi: true, wide: true },
  { key: 'phones', label: 'Phone' },
  { key: 'email', label: 'Email' },
  { key: 'gstin', label: 'GSTIN' },
];

/** The estimate's header: every line typed here, no logo. Admins can keep it for new estimates. */
function HeaderCard({ e, c, setC, editable, isAdmin }: { e: EstimateResponse; c: EntityQuotationContent; setC: (p: Partial<EntityQuotationContent>) => void; editable: boolean; isAdmin: boolean }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const h: EstimateHeader = c.header ?? e.defaultHeader ?? { orgName: '' };
  const set = (k: keyof EstimateHeader, v: string) => setC({ header: { ...h, [k]: v || (k === 'orgName' ? '' : null) } });
  const keep = async () => {
    setBusy(true);
    try {
      await api(`/estimates/${e.id}`, { method: 'PUT', json: { content: { ...c, header: h }, saveHeaderAsDefault: true } });
      toast.ok('New estimates will start with this header.');
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card p-4" aria-label="Header">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-semibold text-ink">Header</h2>
          <p className="text-sm text-ink-muted">Printed at the top of this estimate. No logo.</p>
        </div>
        {editable && isAdmin && (
          <Button variant="secondary" onClick={keep} disabled={busy || !h.orgName}>
            Use for new estimates
          </Button>
        )}
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        {HEADER_FIELDS.map((f) => (
          <Field key={f.key} label={f.label} help={f.help} className={f.wide ? 'sm:col-span-3' : undefined}>
            {f.multi ? (
              <textarea className="input min-h-[56px]" value={h[f.key] ?? ''} readOnly={!editable} onChange={(ev) => set(f.key, ev.target.value)} />
            ) : (
              <input className="input" value={h[f.key] ?? ''} readOnly={!editable} onChange={(ev) => set(f.key, ev.target.value)} />
            )}
          </Field>
        ))}
      </div>
    </section>
  );
}
