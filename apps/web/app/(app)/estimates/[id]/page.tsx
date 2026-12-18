'use client';
import clsx from 'clsx';
import { ChevronLeft, ChevronRight, Eye, FileDown, Lock, Pencil, Plus, Save, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import useSWR from 'swr';
import { displayDate, toLocalIso } from '@pow/core';
import type { EntityQuotationContent, EstimateHeader } from '@pow/core';
import { api, fetcher } from '@/lib/api';
import { useSession } from '@/lib/session';
import { useToast } from '@/components/toast';
import { DocEditor, totalsOf } from '@/components/doc/DocEditor';
import { inr } from '@/components/review/model';
import { Button, EmptyState, Field, SearchSelect, Skeleton } from '@/components/ui';

interface EstimateResponse {
  id: string;
  number: string | null;
  title: string;
  createdAt: string;
  content: EntityQuotationContent;
  editable: boolean;
  /** the date alone may be corrected (Admins, Viewers), even after the order is approved */
  canEditDate?: boolean;
  order: { id: string; type: 'PO' | 'WO'; status: string; number: string | null; revision: number } | null;
  billId: string | null;
  siteId?: string | null;
  siteQuotationLayout?: number | null;
  defaultHeader: EstimateHeader | null;
  defaultRecipient: { name: string; address: string | null } | null;
  shops: { name: string; address: string | null; gstin: string | null }[];
}

export default function EstimatePage() {
  const { id } = useParams<{ id: string }>();
  const { data, error } = useSWR<EstimateResponse>(`/estimates/${id}`, fetcher, { revalidateOnFocus: false });
  if (error) return <EmptyState title="Quotation not found" body={error.message} action={<Link href="/orders" className="btn-secondary">Back to orders</Link>} />;
  if (!data) return <Skeleton className="h-96" />;
  return <EstimateEditor key={data.id} e={data} />;
}

/** Quotation / Rate Statement: own letterhead, editable date. */
function EstimateEditor({ e }: { e: EstimateResponse }) {
  const toast = useToast();
  const { me } = useSession();
  const [c, setC0] = useState<EntityQuotationContent>(() => ({ ...e.content, sourceShop: e.shops?.find((shop) => shop.name.toLocaleLowerCase() === e.content.sourceShop?.name?.toLocaleLowerCase()) ?? null }));
  const [view, setView] = useState<'edit' | 'preview'>(e.editable || e.canEditDate ? 'edit' : 'preview');
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [galleryLayout, setGalleryLayout] = useState(e.content.draftLayout ?? 0);
  const [previewKey, setPreviewKey] = useState(0);
  const [savingSiteDesign, setSavingSiteDesign] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveHeaderAsDefault, setSaveHeaderAsDefault] = useState(false);
  const setC = (patch: Partial<EntityQuotationContent>) => {
    setDirty(true);
    setSaveError(null);
    setC0((x) => ({ ...x, ...patch }));
  };
  const chooseLayout = (layout: number) => {
    setGalleryLayout(layout);
    if (c.draftLayout !== layout) setC({ draftLayout: layout });
  };
  const editable = e.editable;
  const saveNow = async () => {
    if (!editable || !dirty || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const content = saveHeaderAsDefault ? { ...c, header: c.header ?? e.defaultHeader } : c;
      await api(`/estimates/${e.id}`, { method: 'PUT', json: { content, saveHeaderAsDefault } });
      setDirty(false);
      setSaveHeaderAsDefault(false);
      setPreviewKey((key) => key + 1);
      toast.ok('Quotation saved');
    } catch (error: any) {
      setSaveError(error?.message || 'Could not save the quotation');
    } finally {
      setSaving(false);
    }
  };
  const saveSiteDesign = async () => {
    if (!editable || !e.siteId || savingSiteDesign) return;
    setSavingSiteDesign(true);
    try {
      const next = { ...c, draftLayout: galleryLayout };
      await api(`/estimates/${e.id}`, { method: 'PUT', json: { content: next } });
      setC0(next);
      setDirty(false);
      setPreviewKey((key) => key + 1);
      toast.ok(`Design ${galleryLayout + 1} saved for this site and quotation`);
    } catch (error: any) {
      toast.error(error?.message || 'Could not save the site quotation design');
    } finally {
      setSavingSiteDesign(false);
    }
  };
  const madeIso = toLocalIso(new Date(e.createdAt));
  const totals = totalsOf((c.includeGst === true ? c : {
    ...c,
    lines: (c.lines ?? []).map((line) => ({ ...line, gstRate: null })),
    charges: (c.charges ?? []).filter((charge) => !/\bTCS\b/i.test(charge.label)).map((charge) => ({ ...charge, taxable: false })),
  }) as any);
  const orderNo = e.order ? (e.order.number ? `${e.order.number}${e.order.revision ? `-R${e.order.revision}` : ''}` : `the ${e.order.type} draft`) : 'the purchase';
  const back = e.order ? `/orders/${e.order.id}` : `/purchases/${e.billId}`;

  return (
    <div className="mx-auto max-w-4xl pb-32">
      <Link href={back} className="inline-flex min-h-[36px] items-center gap-1 text-sm text-ink-muted hover:text-navy-800">
        <ChevronLeft className="h-4 w-4" /> Back to {orderNo}
      </Link>
      <div className="mt-1 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm text-ink-muted">{c.title === 'RATE STATEMENT' ? 'Rate statement' : 'Quotation'}</p>
          <h1 className="h-page truncate tabular-nums">{e.number}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
            <span className="chip bg-white text-ink-soft ring-1 ring-line">
              {c.pricing?.basis === 'MARGIN' && c.pricing.marginPct ? `Bill rate ${c.pricing.marginPct > 0 ? '+' : '−'} ${Math.abs(c.pricing.marginPct)}%` : c.pricing?.basis === 'OWN' ? 'Own rates' : 'Bill rate'}
            </span>
            {editable && <span className={clsx(saveError ? 'text-danger' : dirty ? 'text-attention' : 'text-ink-muted')}>{saveError ? 'Not saved' : dirty ? 'Unsaved changes' : 'Saved'}</span>}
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
          {view === 'preview' && <Button variant="secondary" onClick={() => setGalleryOpen((open) => !open)}>{galleryOpen ? 'Close designs' : 'Browse 50 designs'}</Button>}
        </div>
      </div>
      {saveError && <p className="mt-3 rounded-lg border border-danger/30 bg-danger-bg px-3 py-2 text-sm text-danger">{saveError}</p>}

      {view === 'preview' ? (
        galleryOpen ? (
          <section className="card mt-4 p-4" aria-label="Quotation design gallery">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="h-section">Quotation design {galleryLayout + 1} of 50</h2>
                <p className="mt-1 text-sm text-ink-muted">Choose a design to mark it for saving. Save below to apply it to this quotation and site.</p>
              </div>
              <div className="flex gap-2">
                <Button variant="secondary" disabled={galleryLayout === 0} onClick={() => chooseLayout(Math.max(0, galleryLayout - 1))}><ChevronLeft className="h-4 w-4" /> Previous</Button>
                <Button variant="secondary" disabled={galleryLayout === 49} onClick={() => chooseLayout(Math.min(49, galleryLayout + 1))}>Next <ChevronRight className="h-4 w-4" /></Button>
              </div>
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-navy-50/70 p-3">
              <p className="text-sm text-ink-soft">This design is saved for this quotation and becomes the unique template for this site’s future quotations.</p>
              <Button disabled={!editable || !e.siteId || savingSiteDesign} loading={savingSiteDesign} onClick={saveSiteDesign}>Use design {galleryLayout + 1} for this site</Button>
            </div>
            <div className="mt-4 grid grid-cols-5 gap-2 sm:grid-cols-10" role="group" aria-label="Select a quotation design preview">
              {Array.from({ length: 50 }, (_, index) => (
                <button key={index} type="button" aria-pressed={galleryLayout === index} onClick={() => chooseLayout(index)} className={clsx('min-h-[40px] rounded-md border text-sm font-medium tabular-nums', galleryLayout === index ? 'border-navy-700 bg-navy-700 text-white' : 'border-line bg-white text-ink-soft hover:bg-navy-50')}>
                  {index + 1}
                </button>
              ))}
            </div>
            <div className="mt-4 overflow-hidden rounded-lg border border-line">
              <iframe key={`${e.id}-${galleryLayout}`} title={`Quotation design ${galleryLayout + 1}`} src={`/api/estimates/${e.id}/preview?layout=${galleryLayout}`} className="h-[75vh] w-full bg-white" />
            </div>
          </section>
        ) : (
          <div className="card mt-4 overflow-hidden">
            <iframe key={previewKey} title="Quotation preview" src={`/api/estimates/${e.id}/preview`} className="h-[75vh] w-full bg-white" />
          </div>
        )
      ) : (
        <div className="mt-4 space-y-5">
          <HeaderCard e={e} c={c} setC={setC} editable={editable} madeIso={madeIso} canSaveDefault={me?.role === 'SUPER_ADMIN' || me?.role === 'ADMIN'} saveHeaderAsDefault={saveHeaderAsDefault} onSaveDefaultChange={(checked) => { setSaveHeaderAsDefault(checked); setDirty(true); }} onDateSaved={(estimateDate) => { setC0((x) => ({ ...x, estimateDate } as EntityQuotationContent)); setPreviewKey((k) => k + 1); }} />
          <section className="card grid gap-3 p-4 sm:grid-cols-2" aria-label="Quotation details">
            <Field label="Shop name">
              <SearchSelect ariaLabel="Shop name" value={e.shops?.find((shop) => shop.name.toLocaleLowerCase() === c.sourceShop?.name?.toLocaleLowerCase())?.name} options={(e.shops ?? []).map((shop) => ({ value: shop.name, label: shop.name, hint: shop.address ?? undefined }))} disabled={!editable} placeholder="Select a shop from this site’s master" onChange={(name) => { const shop = e.shops.find((item) => item.name === name); if (shop) setC({ sourceShop: shop }); }} />
            </Field>
            <Field label="Subject" className="sm:col-span-2">
              <input className="input" value={c.subject ?? ''} readOnly={!editable} onChange={(ev) => setC({ subject: ev.target.value || null })} />
            </Field>
            <div className="sm:col-span-2">
              <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-line p-3">
                <input type="checkbox" className="mt-1" checked={c.includeGst === true} disabled={!editable} onChange={(ev) => setC({ includeGst: ev.target.checked })} />
                <span>
                  <span className="block text-sm font-medium">Include GST in quotation</span>
                  <span className="mt-0.5 block text-xs text-ink-muted">Off by default. When enabled, the item GST rates and tax breakdown are included in the printed quotation and total. Set the GST % on each item below; enabling this does not choose a tax rate.</span>
                </span>
              </label>
              {c.includeGst === true && c.lines.some((line) => line.gstRate == null || line.gstRate <= 0) && (
                <p className="mt-2 rounded-lg border border-attention-ring bg-attention-bg p-3 text-sm text-ink-soft">
                  GST is enabled, but one or more items have no GST rate. Expand those items below and set the correct GST % to calculate and print GST.
                </p>
              )}
            </div>
            <Field label="Shop address" className="sm:col-span-2">
              <textarea className="input min-h-[56px]" value={c.sourceShop?.address ?? ''} readOnly={!editable} onChange={(ev) => setC({ sourceShop: { ...c.sourceShop, name: c.sourceShop?.name ?? '', address: ev.target.value || null } })} />
            </Field>
            <Field label="Shop GSTIN">
              <input className="input" value={c.sourceShop?.gstin ?? ''} readOnly />
            </Field>
            <Field label="For" className="sm:col-span-2">
              <input className="input" value={c.to?.name ?? ''} readOnly={!editable} onChange={(ev) => setC({ to: { ...c.to, name: ev.target.value } })} />
            </Field>
            <Field label="For address" className="sm:col-span-2">
              <textarea className="input min-h-[80px]" value={c.to?.address ?? ''} readOnly={!editable} onChange={(ev) => setC({ to: { ...c.to, address: ev.target.value || null } })} />
            </Field>
            {editable && e.defaultRecipient && <Button variant="secondary" onClick={() => setC({ to: { ...c.to, ...e.defaultRecipient! } })}>Use site address</Button>}
            <Field label="Reference" help="Optional, for example: As per site requirement / indent no. 12">
              <input className="input" value={c.referenceText ?? ''} readOnly={!editable} onChange={(ev) => setC({ referenceText: ev.target.value || null })} />
            </Field>
            <Field label="Reference date" help="Optional. Printed after the reference.">
              <input className="input" type="date" value={c.referenceDate ?? ''} readOnly={!editable} onChange={(ev) => setC({ referenceDate: ev.target.value || null })} />
            </Field>
          </section>

          <DocEditor value={c as any} editable={editable} userName={me?.name} onChange={(fn) => (setDirty(true), setSaveError(null), setC0((x) => fn(x as any) as any))} onRemoved={(msg, undo) => toast.ok(msg, { undo })} />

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
              Taxable {inr(totals.taxable)} {c.includeGst === true ? `· GST ${inr(totals.totalTax)}` : '· GST excluded'}
            </p>
            <p className="text-lg font-semibold tabular-nums">{inr(totals.grandTotal)}</p>
          </div>
          {editable && (
            <Button variant="secondary" loading={saving} disabled={!dirty} onClick={saveNow}>
              <Save className="h-4 w-4" /> Save
            </Button>
          )}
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

/** The quotation header: every line is editable, with no logo. */
function HeaderCard({ e, c, setC, editable, madeIso, canSaveDefault, saveHeaderAsDefault, onSaveDefaultChange, onDateSaved }: { e: EstimateResponse; c: EntityQuotationContent; setC: (p: Partial<EntityQuotationContent>) => void; editable: boolean; madeIso: string; canSaveDefault: boolean; saveHeaderAsDefault: boolean; onSaveDefaultChange: (checked: boolean) => void; onDateSaved?: (estimateDate: string | null) => void }) {
  const toast = useToast();
  const shop = c.sourceShop?.name?.trim() ? c.sourceShop : null;
  const h: EstimateHeader = shop ? { orgName: shop.name, address: shop.address } : c.header ?? e.defaultHeader ?? { orgName: '' };
  const set = (k: keyof EstimateHeader, v: string) => {
    if (shop && (k === 'orgName' || k === 'address')) setC({ sourceShop: { ...shop, [k === 'orgName' ? 'name' : 'address']: v } });
    else setC({ header: { ...h, [k]: v || (k === 'orgName' ? '' : null) } });
  };
  return (
    <section className="card p-4" aria-label="Header">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-semibold text-ink">Header and date</h2>
          <p className="text-sm text-ink-muted">Printed at the top of this quotation.</p>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Quotation date">
          <input
            className="input"
            type="date"
            value={c.estimateDate ?? madeIso}
            readOnly={!editable && !e.canEditDate}
            onChange={async (ev) => {
              const v = ev.target.value;
              if (editable) return setC({ estimateDate: v && v !== madeIso ? v : null });
              // date only: saved straight away, on its own
              if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || v.slice(0, 4) < '2000') return;
              try {
                await api(`/estimates/${e.id}/date`, { method: 'PUT', json: { estimateDate: v } });
                toast.ok('Date saved');
                onDateSaved?.(v !== madeIso ? v : null);
              } catch (err) {
                toast.error(err);
              }
            }}
          />
        </Field>
        {HEADER_FIELDS.filter((f) => !shop || f.key === 'orgName' || f.key === 'address').map((f) => (
          <Field key={f.key} label={f.label} help={f.help} className={f.wide ? 'sm:col-span-3' : undefined}>
            {f.multi ? (
              <textarea className="input min-h-[56px]" value={h[f.key] ?? ''} readOnly={!editable} onChange={(ev) => set(f.key, ev.target.value)} />
            ) : (
              <input className="input" value={h[f.key] ?? ''} readOnly={!editable} onChange={(ev) => set(f.key, ev.target.value)} />
            )}
          </Field>
        ))}
      </div>
      {editable && canSaveDefault && !shop && (
        <label className="mt-3 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={saveHeaderAsDefault} onChange={(event) => onSaveDefaultChange(event.target.checked)} />
          Use this header for new quotations at this site
        </label>
      )}
    </section>
  );
}
