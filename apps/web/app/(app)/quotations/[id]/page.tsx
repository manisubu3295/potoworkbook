'use client';
import clsx from 'clsx';
import { BadgeCheck, ChevronLeft, Eye, FileDown, Lock, Pencil, Plus, Trash2, X } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import useSWR from 'swr';
import { displayDate } from '@pow/core';
import type { EntityQuotationContent, EstimateHeader } from '@pow/core';
import { api, fetcher } from '@/lib/api';
import { saveLabel, useAutosave } from '@/lib/autosave';
import { useSession } from '@/lib/session';
import { useToast } from '@/components/toast';
import { DocEditor, totalsOf } from '@/components/doc/DocEditor';
import { inr } from '@/components/review/model';
import { Button, ConfirmDialog, EmptyState, Field, Modal, Skeleton, Stepper } from '@/components/ui';

interface QuotationResponse {
  id: string;
  status: 'DRAFT' | 'ISSUED' | 'CANCELLED';
  number: string | null;
  docDate: string;
  billId: string | null;
  cancelReason: string | null;
  content: EntityQuotationContent;
  issuer: { id: string; name: string; shortCode: string; gstin: string | null };
  to: { id: string; name: string } | null;
  site: { id: string; name: string } | null;
  canEdit: boolean;
}

const fmt = (d: string | null | undefined) => displayDate(d) || '—';

export default function QuotationPage() {
  const { id } = useParams<{ id: string }>();
  const { data, error, mutate } = useSWR<QuotationResponse>(`/quotations/${id}`, fetcher, { revalidateOnFocus: false });
  if (error) return <EmptyState title="Quotation not found" body={error.message} action={<Link href="/" className="btn-secondary">Back to sites</Link>} />;
  if (!data) return <Skeleton className="h-96" />;
  return <QuotationEditor key={`${data.id}:${data.status}`} q={data} reload={() => mutate()} />;
}

/** A quotation issued by one of the client's own organisations, on its own letterhead, with its real date. */
function QuotationEditor({ q, reload }: { q: QuotationResponse; reload: () => void }) {
  const toast = useToast();
  const router = useRouter();
  const { me, can } = useSession();
  const [c, setC0] = useState<EntityQuotationContent>(q.content);
  const [view, setView] = useState<'edit' | 'preview'>(q.canEdit ? 'edit' : 'preview');
  const [previewKey, setPreviewKey] = useState(0);
  const [confirm, setConfirm] = useState<null | 'issue' | 'cancel'>(null);
  const [reason, setReason] = useState('');
  const save = useAutosave<EntityQuotationContent>(`quotation:${q.id}`, `/quotations/${q.id}`, (content) => ({ content }), c, q.canEdit, () => setPreviewKey((k) => k + 1));
  const setC = (patch: Partial<EntityQuotationContent>) => {
    save.markDirty();
    setC0((x) => ({ ...x, ...patch }));
  };
  const editable = q.canEdit;
  const totals = totalsOf(c as any);
  useEffect(() => setReason(''), [confirm]);

  const act = async (path: string, body?: unknown) => {
    try {
      if (save.isDirty()) await api(`/quotations/${q.id}`, { method: 'PUT', json: { content: c } });
      const r = await api<any>(`/quotations/${q.id}/${path}`, { method: 'POST', json: body ?? {} });
      toast.ok(path === 'issue' ? `Issued ${r.number}` : 'Quotation deleted');
      if (path === 'cancel' && q.billId) router.push(`/purchases/${q.billId}`);
      else reload();
    } catch (e) {
      toast.error(e);
    } finally {
      setConfirm(null);
    }
  };

  const basis = c.pricing?.basis === 'MARGIN' ? `Bill rate + ${c.pricing.marginPct}%` : c.pricing?.basis === 'OWN' ? 'Own rates' : 'Bill rate';
  return (
    <div className="mx-auto max-w-4xl pb-32">
      <Stepper step={2} />
      {q.billId && (
        <Link href={`/purchases/${q.billId}`} className="inline-flex min-h-[36px] items-center gap-1 text-sm text-ink-muted hover:text-navy-800">
          <ChevronLeft className="h-4 w-4" /> Back to the purchase
        </Link>
      )}
      <div className="mt-1 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm text-ink-muted">Quotation from {q.issuer.name}</p>
          <h1 className="h-page truncate tabular-nums">{q.number ?? 'Quotation'}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
            <span className={clsx('chip', q.status === 'ISSUED' ? 'bg-ok-bg text-ok' : q.status === 'CANCELLED' ? 'bg-danger-bg text-danger' : 'bg-navy-50 text-navy-700')}>{q.status === 'ISSUED' ? 'Issued' : q.status === 'CANCELLED' ? 'Cancelled' : 'Not issued'}</span>
            <span className="text-ink-muted">{basis}</span>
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
          <a href={`/api/quotations/${q.id}/pdf`} target="_blank" rel="noreferrer" className="btn-secondary min-h-[44px]">
            <FileDown className="h-4 w-4" /> PDF
          </a>
        </div>
      </div>
      {save.error && <p className="mt-3 rounded-lg border border-danger/30 bg-danger-bg px-3 py-2 text-sm text-danger">{save.error}</p>}
      {q.status === 'CANCELLED' && <p className="mt-3 rounded-lg border border-danger/30 bg-danger-bg px-3 py-2 text-sm">Deleted{q.cancelReason ? `: ${q.cancelReason}` : ''}.</p>}
      {q.status === 'ISSUED' && editable && <p className="mt-3 rounded-lg border border-attention-ring bg-attention-bg px-3 py-2 text-sm">This quotation is issued. You can still change any section; changes save as you type, the number {q.number} and date stay the same, and every change is kept in the audit log.</p>}

      {view === 'preview' ? (
        <div className="card mt-4 overflow-hidden">
          <iframe key={previewKey} title="Quotation preview" src={`/api/quotations/${q.id}/preview`} className="h-[75vh] w-full bg-white" />
        </div>
      ) : (
        <div className="mt-4 space-y-5">
          <section className="card p-4" aria-label="Quotation header">
            <h2 className="h-section mb-3">Quotation header</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              {([
                ['orgName', 'Organisation name'],
                ['trustLine', 'Managed by line'],
                ['address', 'Address'],
                ['phones', 'Phone'],
                ['email', 'Email'],
                ['gstin', 'GSTIN'],
              ] as [keyof EstimateHeader, string][]).map(([key, label]) => (
                key === 'address'
                  ? <Field key={key} label={label} className="sm:col-span-2"><textarea className="input min-h-[64px]" value={c.header?.[key] ?? ''} readOnly={!editable} onChange={(e) => setC({ header: { ...c.header, orgName: c.header?.orgName ?? 'Amrita Vidyalayam', [key]: e.target.value || null } })} /></Field>
                  : <Field key={key} label={label}><input className={`input${key === 'gstin' ? ' uppercase' : ''}`} maxLength={key === 'gstin' ? 20 : undefined} value={c.header?.[key] ?? ''} readOnly={!editable} onChange={(e) => setC({ header: { ...c.header, orgName: c.header?.orgName ?? 'Amrita Vidyalayam', [key]: e.target.value || null } })} /></Field>
              ))}
            </div>
          </section>
          <section className="card grid gap-3 p-4 sm:grid-cols-2" aria-label="Quotation">
            <Field label="Issued by" help="Quotation header fields above can be changed for this document.">
              <div className="input flex items-center gap-2 bg-navy-50/40 text-ink-soft">
                <Lock className="h-4 w-4" /> {q.issuer.name}
              </div>
            </Field>
            <Field label="Date" help="The day the quotation is made. It cannot be changed.">
              <div className="input flex items-center gap-2 bg-navy-50/40 text-ink-soft">
                <Lock className="h-4 w-4" /> {fmt(q.docDate)}
              </div>
            </Field>
            <Field label="Title">
              <input className="input" value={c.title} readOnly={!editable} onChange={(e) => setC({ title: e.target.value })} />
            </Field>
            <Field label="Valid for" help="e.g. 30 days">
              <input className="input" value={c.validity ?? ''} readOnly={!editable} onChange={(e) => setC({ validity: e.target.value || null })} />
            </Field>
            <Field label="To: name">
              <input className="input" value={c.to?.name ?? ''} readOnly={!editable} onChange={(e) => setC({ to: { ...c.to, name: e.target.value } })} />
            </Field>
            <Field label="To: GSTIN">
              <input className="input uppercase" maxLength={15} value={c.to?.gstin ?? ''} readOnly={!editable} onChange={(e) => setC({ to: { ...c.to, name: c.to?.name ?? '', gstin: e.target.value.toUpperCase() || null } })} />
            </Field>
            <Field label="To: address" className="sm:col-span-2">
              <textarea className="input min-h-[64px]" value={c.to?.address ?? ''} readOnly={!editable} onChange={(e) => setC({ to: { ...c.to, name: c.to?.name ?? '', address: e.target.value || null } })} />
            </Field>
            <Field label="Subject" className="sm:col-span-2">
              <input className="input" value={c.subject ?? ''} readOnly={!editable} onChange={(e) => setC({ subject: e.target.value || null })} />
            </Field>
            <Field label="Reference line" help="e.g. With reference to your enquiry">
              <input className="input" value={c.referenceText ?? ''} readOnly={!editable} onChange={(e) => setC({ referenceText: e.target.value || null })} />
            </Field>
            <Field label="Reference date" help="Only if you know it">
              <div className="flex gap-1">
                <input type="date" className="input" value={c.referenceDate ?? ''} readOnly={!editable} onChange={(e) => setC({ referenceDate: e.target.value || null })} />
                {editable && c.referenceDate && (
                  <button aria-label="Clear reference date" className="rounded-lg px-2 text-ink-muted hover:text-danger" onClick={() => setC({ referenceDate: null })}>
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
            </Field>
            <Field label="Site name on the document" className="sm:col-span-2">
              <input className="input" value={c.siteName ?? ''} readOnly={!editable} onChange={(e) => setC({ siteName: e.target.value || null })} />
            </Field>
          </section>

          <DocEditor value={c as any} editable={editable} userName={me?.name} onChange={(fn) => (save.markDirty(), setC0((x) => fn(x as any) as any))} onRemoved={(msg, undo) => toast.ok(msg, { undo })} />

          <section className="card space-y-3 p-4" aria-labelledby="qterms-h">
            <div className="flex items-center justify-between">
              <h2 id="qterms-h" className="h-section">
                Terms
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
                  <textarea aria-label={`Term ${i + 1}`} className="input min-h-[44px] flex-1" rows={1} value={t} readOnly={!editable} onChange={(e) => setC({ terms: (c.terms ?? []).map((x, j) => (j === i ? e.target.value : x)) })} />
                  {editable && (
                    <button aria-label={`Delete term ${i + 1}`} className="mt-1 rounded-lg p-2.5 text-ink-muted hover:text-danger" onClick={() => setC({ terms: (c.terms ?? []).filter((_, j) => j !== i) })}>
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </li>
              ))}
            </ol>
            <Field label="Notes">
              <textarea className="input min-h-[64px]" value={c.notes ?? ''} readOnly={!editable} onChange={(e) => setC({ notes: e.target.value || null })} />
            </Field>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Signatory label">
                <input className="input" value={c.signatory?.label ?? ''} readOnly={!editable} onChange={(e) => setC({ signatory: { ...c.signatory, label: e.target.value } })} />
              </Field>
              <Field label="Signatory name">
                <input className="input" value={c.signatory?.name ?? ''} readOnly={!editable} onChange={(e) => setC({ signatory: { ...c.signatory, label: c.signatory?.label ?? '', name: e.target.value || null } })} />
              </Field>
              <Field label="Designation">
                <input className="input" value={c.signatory?.designation ?? ''} readOnly={!editable} onChange={(e) => setC({ signatory: { ...c.signatory, label: c.signatory?.label ?? '', designation: e.target.value || null } })} />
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
          {q.status !== 'CANCELLED' && q.canEdit && (
            <Button variant="ghost" className="text-danger" onClick={() => setConfirm('cancel')}>
              {q.status === 'DRAFT' ? 'Discard' : 'Delete quotation'}
            </Button>
          )}
          {q.status === 'DRAFT' && editable && (
            <Button onClick={() => setConfirm('issue')}>
              <BadgeCheck className="h-4 w-4" /> Issue quotation
            </Button>
          )}
          {q.status === 'ISSUED' && q.billId && (
            <Link href={`/purchases/${q.billId}`} className="btn-primary">
              Continue to the order
            </Link>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirm === 'issue'}
        title="Issue this quotation?"
        body="It gets a random number in one of these formats: QT-YYYYMMDD-#### (four digits), QT-### (three digits), or ##/Q (two digits). It also gets today’s date. You can still edit or delete it afterwards."
        confirmLabel="Issue"
        onConfirm={() => act('issue')}
        onClose={() => setConfirm(null)}
      />
      <Modal
        open={confirm === 'cancel'}
        onClose={() => setConfirm(null)}
        title={q.status === 'DRAFT' ? 'Discard this quotation?' : 'Delete this quotation?'}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirm(null)}>
              Keep
            </Button>
            <Button variant="danger" disabled={reason.trim().length < 3} onClick={() => act('cancel', { reason: reason.trim() })}>
              {q.status === 'DRAFT' ? 'Discard' : 'Delete quotation'}
            </Button>
          </>
        }
      >
        <p className="mb-3 text-sm text-ink-muted">It is removed from this purchase{q.number ? `; its number ${q.number} is not reused` : ''}. A copy stays in the audit log. Any order already made is not changed. You can then make a new quotation for this purchase.</p>
        <Field label="Reason">
          <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
        </Field>
      </Modal>
    </div>
  );
}
