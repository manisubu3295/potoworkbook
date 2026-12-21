'use client';
import clsx from 'clsx';
import { AlertTriangle, BadgeCheck, CalendarDays, ChevronLeft, ChevronRight, Copy, Eye, FileDown, FileSpreadsheet, History, Lock, MessageCircle, Paperclip, Pencil, Plus, Send, Trash2, Undo2, X } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import useSWR from 'swr';
import { displayDate, toLocalIso } from '@pow/core';
import type { OrderContent } from '@pow/core';
import { api, fetcher, upload } from '@/lib/api';
import { saveLabel, useAutosave } from '@/lib/autosave';
import { loadDraft } from '@/lib/offline';
import { useSession } from '@/lib/session';
import { useToast } from '@/components/toast';
import { EstimateList, EstimateRow } from '@/components/EstimateList';
import { ArrangeReports } from '@/components/ReportSections';
import { DocEditor, totalsOf } from '@/components/doc/DocEditor';
import { inr } from '@/components/review/model';
import { Button, ConfirmDialog, EmptyState, Field, Modal, Skeleton, StatusBadge, Stepper } from '@/components/ui';

interface OrderResponse {
  id: string;
  printDefaults?: { gst?: boolean; totals?: boolean };
  type: 'PO' | 'WO';
  status: 'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED' | 'CANCELLED';
  number: string | null;
  revision: number;
  draftRef: string;
  docDate: string;
  billDate: string | null;
  billId: string | null;
  noQuotationReason: string | null;
  cancelReason: string | null;
  returnReason?: string | null;
  content: OrderContent;
  updatedAt: string;
  site: { id: string; name: string } | null;
  district: { name: string; code: string } | null;
  entity: { name: string; shortCode: string } | null;
  bill: { id: string; billNo: string | null; billDate: string | null; vendorName: string | null; grandTotal: string | null } | null;
  revisions: { revision: number; reason: string; grandTotal: string; createdAt: string }[];
  attachments: { id: string; name: string; size: number; createdAt: string }[];
  quotations: { id: string; number: string | null; status: string; grandTotal: string }[];
  templates: { id: string; name: string; isDefault: boolean }[];
  template: { templateId: string; version: number } | null;
  estimates: EstimateRow[];
  referenceOptions: { kind: 'QUOTATION' | 'ESTIMATE'; label: string; text: string; date: string | null }[];
  /** older orders of this site still without a number: approve them first to keep numbers in date order */
  olderWaiting?: { id: string; draftRef: string; docDate: string; status: string }[];
  workbookRows: number;
  createdByName?: string;
  approvedByName?: string;
  canEdit: boolean;
  canEditDates?: boolean;
  canEditOrderDate?: boolean;
  canArrangeFile?: boolean;
  canApprove: boolean;
  canAmend: boolean;
  canCancel: boolean;
  canDiscard?: boolean;
  canEditNumber?: boolean;
  billDateLocked: boolean;
  lineDates?: Record<string, string>;
}

interface Doc {
  content: OrderContent;
  billDate: string | null;
  templateId: string | null;
  noQuotationReason: string | null;
}

const fmt = (d: string | null | undefined) => displayDate(d) || '—';

/**
 * A date that saves on its own. A half-typed date is ignored (the browser reports it as empty); a date is cleared
 * only with the clear button.
 */
function DateBox({ label, help, value, canEdit, busy, onSave, clearable, max }: { label: string; help?: string; value: string | null; canEdit: boolean; busy?: boolean; onSave: (v: string | null) => void; clearable?: boolean; max?: string }) {
  const [v, setV] = useState(value ?? '');
  useEffect(() => setV(value ?? ''), [value]);
  if (!canEdit)
    return (
      <Field label={label} help={help}>
        <div className="input flex items-center gap-2 bg-navy-50/40 text-ink-soft">
          <Lock className="h-4 w-4" /> {fmt(value)}
        </div>
      </Field>
    );
  return (
    <Field label={label} help={help}>
      <div className="flex gap-1">
        <input
          type="date"
          className={clsx('input', busy && 'opacity-60')}
          value={v}
          max={max}
          disabled={busy}
          onChange={(e) => {
            setV(e.target.value);
            if (e.target.value && /^\d{4}-\d{2}-\d{2}$/.test(e.target.value) && e.target.value.slice(0, 4) >= '2000') onSave(e.target.value);
          }}
        />
        {clearable && value && (
          <button aria-label={`Clear ${label.toLowerCase()}`} className="rounded-lg px-2 text-ink-muted hover:text-danger" disabled={busy} onClick={() => onSave(null)}>
            <X className="h-4 w-4" />
          </button>
        )}
      </div>
    </Field>
  );
}
const todayIso = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);

export default function OrderPage() {
  const { id } = useParams<{ id: string }>();
  const { data, error, mutate } = useSWR<OrderResponse>(`/orders/${id}`, fetcher, { revalidateOnFocus: false });
  if (error) return <EmptyState title="Order not found" body={error.message} action={<Link href="/orders" className="btn-secondary">All orders</Link>} />;
  if (!data) return <Skeleton className="h-96" />;
  return <OrderEditor key={`${data.id}:${data.status}:${data.revision}`} order={data} reload={() => mutate()} />;
}

function OrderEditor({ order, reload }: { order: OrderResponse; reload: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const { me, can } = useSession();
  const editable = order.canEdit;
  const [orderDate, setOrderDate] = useState(() => toLocalIso(new Date(order.docDate)));
  const [dateBusy, setDateBusy] = useState<string | null>(null);
  const [doc, setDoc] = useState<Doc>(() => ({
    content: order.content,
    billDate: order.billDate ? order.billDate.slice(0, 10) : null,
    templateId: order.template?.templateId ?? null,
    noQuotationReason: order.noQuotationReason,
  }));
  const [view, setView] = useState<'edit' | 'preview'>(order.canEdit || order.canEditDates ? 'edit' : 'preview');
  const [previewKey, setPreviewKey] = useState(0);
  const [confirm, setConfirm] = useState<null | 'approve' | 'cancel' | 'return' | 'discard' | 'number'>(null);
  const [busy, setBusy] = useState(false);
  const save = useAutosave<Doc>(
    `order:${order.id}`,
    `/orders/${order.id}`,
    // dates are saved on their own (Dates card), so they can be corrected at any stage
    (d) => ({ content: d.content, templateId: d.templateId ?? undefined, noQuotationReason: d.noQuotationReason }),
    doc,
    order.canEdit,
    (r) => {
      if (r?.status && r.status !== order.status) reload();
      // the server may set "PACKING & FORWARDING : Included" from a freight / L & F charge: show it
      if (Array.isArray(r?.terms)) setDoc((d) => (JSON.stringify(d.content.terms) === JSON.stringify(r.terms) ? d : { ...d, content: { ...d.content, terms: r.terms } }));
      setPreviewKey((k) => k + 1);
    },
  );

  // a draft kept on this phone (offline) wins over the server copy if it is newer
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current || !order.canEdit) return;
    restored.current = true;
    loadDraft<Doc>(`order:${order.id}`).then((d) => {
      if (d && d.savedAt > Date.parse(order.updatedAt)) {
        save.markDirty();
        setDoc(d.data);
        toast.info('Restored changes saved on this phone.');
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const change = (fn: (d: Doc) => Doc) => {
    if (order.canEdit) save.markDirty();
    setDoc(fn);
  };
  const setC = (patch: Partial<OrderContent>) => change((d) => ({ ...d, content: { ...d.content, ...patch } }));
  const c = doc.content;
  const totals = totalsOf(c as any);
  const isWO = order.type === 'WO';
  const name = order.number ? `${order.number}${order.revision ? `-R${order.revision}` : ''}` : order.draftRef;

  const flush = async () => {
    if (!save.isDirty()) return;
    await api(`/orders/${order.id}`, { method: 'PUT', json: { content: doc.content, templateId: doc.templateId ?? undefined, noQuotationReason: doc.noQuotationReason } });
  };

  /** A date is saved straight away, on its own: Admins and Viewers may correct dates even after approval. */
  type DateKey = 'orderDate' | 'billDate' | 'indentDate' | 'referenceDate';
  const dateValue: Record<DateKey, string | null> = { orderDate, billDate: doc.billDate, indentDate: c.indentDate ?? null, referenceDate: c.referenceDate ?? null };
  const saveDate = async (key: DateKey, value: string | null) => {
    if ((dateValue[key] ?? null) === value) return;
    setDateBusy(key);
    try {
      const r = await api<{ docDate: string; billDate: string | null; indentDate: string | null; referenceDate: string | null }>(`/orders/${order.id}/dates`, { method: 'PUT', json: { [key]: value } });
      if (r.docDate) setOrderDate(toLocalIso(new Date(r.docDate)));
      setDoc((d) => ({ ...d, billDate: r.billDate ?? null, content: { ...d.content, indentDate: r.indentDate ?? null, referenceDate: r.referenceDate ?? null } }));
      setPreviewKey((k) => k + 1);
      toast.ok('Date saved');
    } catch (e) {
      toast.error(e);
    } finally {
      setDateBusy(null);
    }
  };
  const act = async (path: string, body?: unknown, ok?: string) => {
    setBusy(true);
    try {
      await flush();
      const r = await api<any>(`/orders/${order.id}/${path}`, { method: 'POST', json: body ?? {} });
      if (ok) toast.ok(ok.replace('{number}', r?.number ?? ''), r?.renumbered?.length ? { detail: `It is back-dated, so ${r.renumbered.length} later order${r.renumbered.length > 1 ? 's' : ''} moved up one number.` } : undefined);
      reload();
      return r;
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  };

  const share = async () => {
    try {
      const r = await api<{ path: string; text: string }>(`/orders/${order.id}/share`, { method: 'POST' });
      const url = `${window.location.origin}${r.path}`;
      window.open(`https://wa.me/?text=${encodeURIComponent(`${r.text}\n${url}`)}`, '_blank', 'noopener');
    } catch (e) {
      toast.error(e);
    }
  };

  return (
    <div className="mx-auto max-w-4xl pb-32">
      {order.billId && <Stepper step={order.status === 'APPROVED' ? 4 : 3} />}
      {order.site && (
        <Link
          href={order.billId ? `/purchases/${order.billId}` : `/sites/${order.site.id}`}
          className="inline-flex min-h-[36px] items-center gap-1 text-sm text-ink-muted hover:text-navy-800"
        >
          <ChevronLeft className="h-4 w-4" /> {order.billId ? 'All steps for this bill' : order.site.name}
        </Link>
      )}
      <div className="mt-1 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm text-ink-muted">{isWO ? 'Work Order' : 'Purchase Order'}</p>
          <div className="flex items-center gap-1">
            <h1 className="h-page truncate tabular-nums">{name}</h1>
            {order.canEditNumber && (
              <button aria-label="Change the order number" className="rounded-lg p-2 text-navy-700 hover:bg-navy-50" onClick={() => setConfirm('number')}>
                <Pencil className="h-4 w-4" />
              </button>
            )}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <StatusBadge status={order.status} />
            {order.canEdit && <span className={clsx('text-xs', save.state === 'error' ? 'text-danger' : 'text-ink-muted')}>{saveLabel(save.state)}</span>}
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
          <a href={`/api/orders/${order.id}/pdf`} target="_blank" rel="noreferrer" className="btn-secondary min-h-[44px]">
            <FileDown className="h-4 w-4" /> PDF
          </a>
          <Button variant="secondary" onClick={share} aria-label="Share on WhatsApp">
            <MessageCircle className="h-4 w-4" /> Share
          </Button>
        </div>
      </div>

      {save.error && <p className="mt-3 rounded-lg border border-danger/30 bg-danger-bg px-3 py-2 text-sm text-danger">{save.error}</p>}
      {order.status === 'CANCELLED' && (
        <p className="mt-3 rounded-lg border border-danger/30 bg-danger-bg px-3 py-2 text-sm">
          Cancelled{order.cancelReason ? `: ${order.cancelReason}` : ''}. The number stays used and is never given again.
        </p>
      )}
      {order.returnReason && order.status === 'DRAFT' && (
        <p className="mt-3 rounded-lg border border-attention-ring bg-attention-bg px-3 py-2 text-sm">Sent back by the approver: {order.returnReason}</p>
      )}
      {order.status === 'APPROVED' && order.canEdit && (
        <p className="mt-3 flex items-center gap-2 rounded-lg border border-navy-200 bg-navy-50 px-3 py-2 text-sm">
          <Pencil className="h-4 w-4 shrink-0" /> This order is approved, and you can still change it. Changes save on their own. The number stays the same, and the workbook and reports use the new details. Every change is kept in the history.
        </p>
      )}
      {!order.canEdit && order.canEditDates && (
        <p className="mt-3 flex items-center gap-2 rounded-lg border border-navy-200 bg-navy-50 px-3 py-2 text-sm">
          <CalendarDays className="h-4 w-4 shrink-0" /> You can change the dates of this order. Everything else is view only.
        </p>
      )}

      <PurchaseFilePanel order={order} onChange={async () => reload()} />

      {view === 'preview' ? (
        <div className="card mt-4 overflow-hidden">
          <iframe key={previewKey} title="Document preview" src={`/api/orders/${order.id}/preview`} className="h-[75vh] w-full bg-white" />
        </div>
      ) : (
        <div className="mt-4 space-y-5">
          <section className="card p-4" aria-labelledby="dates-h">
            <h2 id="dates-h" className="h-section">
              Dates
            </h2>
            <p className="help">Each date saves as soon as you change it, even after approval.</p>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              <DateBox label={`${isWO ? 'WO' : 'PO'} date`} help={order.canEditOrderDate ? 'The date printed on the order.' : 'Only an Admin can change this.'} value={orderDate} canEdit={!!order.canEditOrderDate} busy={dateBusy === 'orderDate'} onSave={(v) => saveDate('orderDate', v)} />
              <DateBox label="Bill date" help={order.billDateLocked ? 'The date on the shop’s bill. The bill takes the new date too.' : 'The date on the shop’s bill, if there is one.'} value={doc.billDate} max={todayIso()} canEdit={!!order.canEditDates} clearable={!order.billDateLocked} busy={dateBusy === 'billDate'} onSave={(v) => saveDate('billDate', v)} />
              <DateBox label="Indent date" value={c.indentDate ?? null} canEdit={!!order.canEditDates} clearable busy={dateBusy === 'indentDate'} onSave={(v) => saveDate('indentDate', v)} />
              <DateBox label="Quotation (reference) date" help="Printed with the reference line." value={c.referenceDate ?? null} canEdit={!!order.canEditDates} clearable busy={dateBusy === 'referenceDate'} onSave={(v) => saveDate('referenceDate', v)} />
            </div>
          </section>

          <section className="card space-y-3 p-4" aria-labelledby="vendor-h">
            <h2 id="vendor-h" className="h-section">
              {isWO ? 'Contractor' : 'Shop'}
            </h2>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Name">
                <input className="input" value={c.vendor?.name ?? ''} readOnly={!editable} onChange={(e) => setC({ vendor: { ...c.vendor, name: e.target.value } })} />
              </Field>
              <Field label="GST number">
                <input className="input uppercase" maxLength={15} value={c.vendor?.gstin ?? ''} readOnly={!editable} onChange={(e) => setC({ vendor: { ...c.vendor, gstin: e.target.value.toUpperCase() || null } })} />
              </Field>
              <Field label="Address" className="sm:col-span-2">
                <textarea className="input min-h-[64px]" value={c.vendor?.address ?? ''} readOnly={!editable} onChange={(e) => setC({ vendor: { ...c.vendor, address: e.target.value || null } })} />
              </Field>
              <Field label="Phone">
                <input className="input" inputMode="tel" value={c.vendor?.phone ?? ''} readOnly={!editable} onChange={(e) => setC({ vendor: { ...c.vendor, phone: e.target.value || null } })} />
              </Field>
              <Field label="Email">
                <input className="input" type="email" value={c.vendor?.email ?? ''} readOnly={!editable} onChange={(e) => setC({ vendor: { ...c.vendor, email: e.target.value || null } })} />
              </Field>
            </div>
          </section>

          <section className="card space-y-3 p-4" aria-labelledby="ref-h">
            <h2 id="ref-h" className="h-section">
              Reference
            </h2>
            {editable && order.referenceOptions?.length > 0 && (
              <Field label="Refer to" help="Fills in the reference line and date for you">
                <select
                  className="input"
                  value={String(order.referenceOptions.findIndex((r) => r.text === (c.referenceText ?? '') && (r.date ?? null) === (c.referenceDate ?? null)))}
                  onChange={(e) => {
                    const r = order.referenceOptions[Number(e.target.value)];
                    setC(r ? { referenceText: r.text, referenceDate: r.date } : { referenceText: null, referenceDate: null });
                  }}
                >
                  <option value="-1">Choose a quotation…</option>
                  {order.referenceOptions.map((r, i) => (
                    <option key={i} value={i}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Reference line" help="For example: With reference to your quotation. The date is under Dates." className="sm:col-span-2">
                <input className="input" value={c.referenceText ?? ''} readOnly={!editable} onChange={(e) => setC({ referenceText: e.target.value || null })} />
              </Field>
              <Field label="Indent no.">
                <input className="input" value={c.indentNo ?? ''} readOnly={!editable} onChange={(e) => setC({ indentNo: e.target.value || null })} />
              </Field>
              <Field label="Indent heading" help="Top line of the purchase indent page">
                <input className="input" placeholder="MATA AMRITANANDAMAYI MATH" value={c.indentHeading ?? ''} readOnly={!editable} onChange={(e) => setC({ indentHeading: e.target.value || null })} />
              </Field>
              <Field label="Institution">
                <input className="input" placeholder={c.header?.orgName ?? 'AMRITA'} value={c.indentInstitution ?? ''} readOnly={!editable} onChange={(e) => setC({ indentInstitution: e.target.value || null })} />
              </Field>
              <Field label="Department" className="sm:col-span-2">
                <input className="input" placeholder="CONSTRUCTION STORE" value={c.indentDepartment ?? ''} readOnly={!editable} onChange={(e) => setC({ indentDepartment: e.target.value || null })} />
              </Field>
              <Field label="Subject" className="sm:col-span-2">
                <input className="input" value={c.subject ?? ''} readOnly={!editable} onChange={(e) => setC({ subject: e.target.value || null })} />
              </Field>
              {isWO && (
                <Field label="Period of work" className="sm:col-span-2" help="Free text, e.g. 01-04-2026 to 15-06-2026">
                  <input className="input" value={c.period ?? ''} readOnly={!editable} onChange={(e) => setC({ period: e.target.value || null })} />
                </Field>
              )}
            </div>
          </section>

          <details className="card group p-4">
            <summary className="flex min-h-[32px] cursor-pointer list-none items-center justify-between text-sm">
              <span>
                <span className="h-section">More details</span>
                <span className="text-ink-muted"> · title, letterhead, addresses</span>
              </span>
              <ChevronRight className="h-4 w-4 transition group-open:rotate-90" />
            </summary>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <Field label="Title on the document">
                <input className="input" value={c.title} readOnly={!editable} onChange={(e) => setC({ title: e.target.value })} />
              </Field>
              <Field label="Letterhead design">
                <select className="input" value={doc.templateId ?? ''} disabled={!order.canEdit} onChange={(e) => change((d) => ({ ...d, templateId: e.target.value || null }))}>
                  {order.templates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                      {t.isDefault ? ' (usual)' : ''}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Site name on the document" className="sm:col-span-2">
                <input className="input" value={c.siteName ?? ''} readOnly={!editable} onChange={(e) => setC({ siteName: e.target.value || null })} />
              </Field>
              <Field label="Bill to: name">
                <input className="input" value={c.billTo?.name ?? ''} readOnly={!editable} onChange={(e) => setC({ billTo: { ...c.billTo, name: e.target.value || null } })} />
              </Field>
              <Field label="Bill to: GST number">
                <input className="input uppercase" maxLength={15} value={c.billTo?.gstin ?? ''} readOnly={!editable} onChange={(e) => setC({ billTo: { ...c.billTo, gstin: e.target.value.toUpperCase() || null } })} />
              </Field>
              <Field label="Bill to: address">
                <textarea className="input min-h-[64px]" value={c.billTo?.address ?? ''} readOnly={!editable} onChange={(e) => setC({ billTo: { ...c.billTo, address: e.target.value || null } })} />
              </Field>
              <Field label="Deliver to (site)">
                <textarea className="input min-h-[64px]" value={c.deliverTo ?? ''} readOnly={!editable} onChange={(e) => setC({ deliverTo: e.target.value || null })} />
              </Field>
              <Field label="Send bills to" className="sm:col-span-2">
                <textarea className="input min-h-[48px]" value={c.billTo?.sendBillsTo ?? ''} readOnly={!editable} onChange={(e) => setC({ billTo: { ...c.billTo, sendBillsTo: e.target.value || null } })} />
              </Field>
              <Field label="Letterhead: organisation name">
                <input className="input" value={c.header?.orgName ?? ''} readOnly={!editable} onChange={(e) => setC({ header: { ...c.header, orgName: e.target.value } })} />
              </Field>
              <Field label="Letterhead: line under the name">
                <input className="input" value={c.header?.trustLine ?? ''} readOnly={!editable} onChange={(e) => setC({ header: { ...c.header, trustLine: e.target.value || null } })} />
              </Field>
              <Field label="Letterhead: address" help="Leave empty to use the usual address">
                <textarea className="input min-h-[48px]" value={c.header?.address ?? ''} readOnly={!editable} onChange={(e) => setC({ header: { ...c.header, address: e.target.value || null } })} />
              </Field>
              <div className="grid gap-3">
                <Field label="Letterhead: phone">
                  <input className="input" value={c.header?.phones ?? ''} readOnly={!editable} onChange={(e) => setC({ header: { ...c.header, phones: e.target.value || null } })} />
                </Field>
                <Field label="Letterhead: email">
                  <input className="input" value={c.header?.email ?? ''} readOnly={!editable} onChange={(e) => setC({ header: { ...c.header, email: e.target.value || null } })} />
                </Field>
              </div>
            </div>
          </details>

          <DocEditor
            value={c as any}
            editable={editable}
            lineDates={order.lineDates}
            workOrder={isWO}
            userName={me?.name}
            onChange={(fn) => change((d) => ({ ...d, content: fn(d.content as any) as any }))}
            onRemoved={(msg, undo) => toast.ok(msg, { undo })}
          />

          <section className="card space-y-2 p-4" aria-labelledby="print-h">
            <h2 id="print-h" className="h-section">
              On the PDF
            </h2>
            <p className="help">For this order only. The usual choice is set in Settings › PDF fields.{!editable ? ' Only the printout changes; amounts stay as approved.' : ''}</p>
            {([
              ['gst', 'GST lines'],
              ['totals', 'Sub total and final total'],
            ] as const).map(([k, label]) => {
              const on = c.print?.[k] ?? order.printDefaults?.[k] !== false;
              return (
                <label key={k} className="flex min-h-[44px] cursor-pointer items-center gap-3 text-sm">
                  <input
                    type="checkbox"
                    className="h-5 w-5 accent-navy-700"
                    checked={on}
                    disabled={!editable && !(can('createDraft') && order.status !== 'CANCELLED')}
                    onChange={async (e) => {
                      const print = { ...(c.print ?? {}), [k]: e.target.checked };
                      if (editable) return setC({ print });
                      try {
                        await api(`/orders/${order.id}/print`, { method: 'PUT', json: { print } });
                        setDoc((d) => ({ ...d, content: { ...d.content, print } }));
                        toast.ok(e.target.checked ? `${label} will print` : `${label} left out of the PDF`);
                      } catch (err) {
                        toast.error(err);
                      }
                    }}
                  />
                  <span>Print {label.toLowerCase()}</span>
                </label>
              );
            })}
          </section>

          <details className="card group space-y-3 p-4">
            <summary className="flex min-h-[32px] cursor-pointer list-none items-center justify-between text-sm">
              <span>
                <span className="h-section">Terms, notes and signature</span>
                <span className="text-ink-muted"> · {(c.terms ?? []).length} term(s)</span>
              </span>
              <ChevronRight className="h-4 w-4 transition group-open:rotate-90" />
            </summary>
            <div className="mt-3 flex items-center justify-between">
              <h3 className="text-sm font-semibold">Terms</h3>
              {editable && (
                <Button variant="ghost" className="min-h-[40px]" onClick={() => setC({ terms: [...(c.terms ?? []), ''] })}>
                  <Plus className="h-4 w-4" /> Add term
                </Button>
              )}
            </div>
            {!(c.terms ?? []).length && <p className="help">No terms.</p>}
            <ol className="space-y-2">
              {(c.terms ?? []).map((t, i) => (
                <li key={i} className="flex items-start gap-2">
                  <span className="mt-3 w-5 text-xs text-ink-faint">{i + 1}.</span>
                  <textarea aria-label={`Term ${i + 1}`} className="input min-h-[44px] flex-1" rows={1} value={t} readOnly={!editable} onChange={(e) => setC({ terms: (c.terms ?? []).map((x, j) => (j === i ? e.target.value : x)) })} />
                  {editable && (
                    <button
                      aria-label={`Delete term ${i + 1}`}
                      className="mt-1 rounded-lg p-2.5 text-ink-muted hover:text-danger"
                      onClick={() => {
                        const before = c.terms ?? [];
                        setC({ terms: before.filter((_, j) => j !== i) });
                        toast.ok('Term deleted', { undo: () => setC({ terms: before }) });
                      }}
                    >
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
              <Field label="Signature heading">
                <input className="input" value={c.signatory?.label ?? ''} readOnly={!editable} onChange={(e) => setC({ signatory: { ...c.signatory, label: e.target.value } })} />
              </Field>
              <Field label="Signed by">
                <input className="input" value={c.signatory?.name ?? ''} readOnly={!editable} onChange={(e) => setC({ signatory: { ...c.signatory, label: c.signatory?.label ?? '', name: e.target.value || null } })} />
              </Field>
              <Field label="Designation">
                <input className="input" value={c.signatory?.designation ?? ''} readOnly={!editable} onChange={(e) => setC({ signatory: { ...c.signatory, label: c.signatory?.label ?? '', designation: e.target.value || null } })} />
              </Field>
            </div>
          </details>

          {!order.billId && (
            <section className="card p-4" aria-labelledby="nq-h">
              <h2 id="nq-h" className="h-section">
                Quotation
              </h2>
              <Field label="No quotation? Note why" help="Only needed if there is no quotation." className="mt-2">
                <textarea className="input min-h-[56px]" value={doc.noQuotationReason ?? ''} readOnly={!order.canEdit} onChange={(e) => change((d) => ({ ...d, noQuotationReason: e.target.value || null }))} />
              </Field>
            </section>
          )}

          <Attachments order={order} reload={reload} />
          <HistoryPanel order={order} />
        </div>
      )}

      {/* sticky footer: total and the one primary action */}
      <div className="fixed inset-x-0 bottom-[64px] z-20 border-t border-line bg-white/95 px-4 py-3 backdrop-blur md:bottom-0 md:left-60">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center gap-2">
          <div className="mr-auto">
            <p className="text-xs text-ink-muted">
              Before GST {inr(totals.taxable)} · GST {inr(totals.totalTax)}
            </p>
            <p className="text-lg font-semibold tabular-nums">{inr(totals.grandTotal)}</p>
          </div>
          {(
            <>
              {order.status !== 'DRAFT' && order.status !== 'PENDING_APPROVAL' && (
                <Button
                  variant="ghost"
                  onClick={async () => {
                    try {
                      const r = await api<{ id: string }>(`/orders/${order.id}/clone`, { method: 'POST' });
                      toast.ok('Copied to a new draft');
                      router.push(`/orders/${r.id}`);
                    } catch (e) {
                      toast.error(e);
                    }
                  }}
                >
                  <Copy className="h-4 w-4" /> Make a copy
                </Button>
              )}
              {order.canDiscard && (
                <Button variant="ghost" className="text-danger" onClick={() => setConfirm('discard')}>
                  <Trash2 className="h-4 w-4" /> Discard draft
                </Button>
              )}
              {order.canCancel && order.status === 'APPROVED' && (
                <Button variant="ghost" className="text-danger" onClick={() => setConfirm('cancel')}>
                  Cancel order
                </Button>
              )}
              {order.canApprove && (
                <>
                  <Button variant="secondary" onClick={() => setConfirm('return')}>
                    <Undo2 className="h-4 w-4" /> Send back
                  </Button>
                  <Button loading={busy} onClick={() => setConfirm('approve')}>
                    <BadgeCheck className="h-4 w-4" /> Approve
                  </Button>
                </>
              )}
              {order.status === 'DRAFT' && order.canEdit && (
                <Button loading={busy} onClick={() => act('submit', undefined, 'Sent for approval')}>
                  <Send className="h-4 w-4" /> Send for approval
                </Button>
              )}
            </>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirm === 'approve'}
        title={`Approve this ${isWO ? 'Work Order' : 'Purchase Order'}?`}
        body={`${
          order.olderWaiting?.length
            ? `Older orders of this site are still waiting (${order.olderWaiting.map((x) => x.draftRef).join(', ')}). `
            : ''
        }It gets its number in date order: if it is dated before orders already approved, it takes the first of their numbers and they move up one. The items go to the workbook and stock.`}
        confirmLabel="Approve"
        onConfirm={() => act('approve', undefined, 'Approved: {number}')}
        onClose={() => setConfirm(null)}
      />
      <ReasonDialog
        open={confirm === 'cancel'}
        title="Cancel this order?"
        body="The order is marked Cancelled and its number is not used again. Its items are taken off the workbook. This cannot be undone."
        label="Cancel order"
        danger
        onSubmit={(reason) => act('cancel', { reason }, 'Order cancelled')}
        onClose={() => setConfirm(null)}
      />
      <ConfirmDialog
        open={confirm === 'discard'}
        title="Discard this draft?"
        body="The draft is deleted. The bill goes back to ready for an order, and its quotations stay with the bill. This cannot be undone."
        confirmLabel="Discard draft"
        danger
        onConfirm={async () => {
          setBusy(true);
          try {
            await api(`/orders/${order.id}`, { method: 'DELETE' });
            toast.ok('Draft discarded');
            router.push(order.billId ? `/purchases/${order.billId}` : order.site ? `/sites/${order.site.id}` : '/orders');
          } catch (e) {
            toast.error(e);
          } finally {
            setBusy(false);
            setConfirm(null);
          }
        }}
        onClose={() => setConfirm(null)}
      />
      <NumberDialog
        open={confirm === 'number'}
        current={order.number ?? ''}
        kind={isWO ? 'WO' : 'PO'}
        onClose={() => setConfirm(null)}
        onSave={async (number) => {
          try {
            await api(`/orders/${order.id}/number`, { method: 'PUT', json: { number } });
            toast.ok(`Number changed to ${number}`);
            setConfirm(null);
            reload();
          } catch (e) {
            toast.error(e);
          }
        }}
      />
      <ReasonDialog open={confirm === 'return'} title="Send back for corrections?" body="The person who made it can correct it and send it again." label="Send back" onSubmit={(reason) => act('return', { reason }, 'Sent back')} onClose={() => setConfirm(null)} />
    </div>
  );
}

/** Admin: type a different number for an approved order (for example to match a paper PO). */
function NumberDialog({ open, current, kind, onSave, onClose }: { open: boolean; current: string; kind: 'PO' | 'WO'; onSave: (n: string) => Promise<void>; onClose: () => void }) {
  const [value, setValue] = useState(current);
  const [busy, setBusy] = useState(false);
  useEffect(() => setValue(current), [open, current]);
  const v = value.trim();
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Change the ${kind} number`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Go back
          </Button>
          <Button loading={busy} disabled={!v || v === current} onClick={async () => (setBusy(true), await onSave(v), setBusy(false))}>
            Save number
          </Button>
        </>
      }
    >
      <p className="mb-3 text-sm text-ink-muted">
        Only if needed, for example to match a paper order. The PDF, workbook and reports use the new number. It cannot be the number of another {kind}. A number typed here stays as typed when a back-dated order moves the others.
      </p>
      <Field label={`${kind} number`}>
        <input className="input font-mono" value={value} maxLength={60} onChange={(e) => setValue(e.target.value)} autoFocus />
      </Field>
    </Modal>
  );
}

function ReasonDialog({ open, title, body, label, danger, onSubmit, onClose }: { open: boolean; title: string; body: string; label: string; danger?: boolean; onSubmit: (reason: string) => void; onClose: () => void }) {
  const [reason, setReason] = useState('');
  useEffect(() => setReason(''), [open]);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Go back
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} disabled={reason.trim().length < 3} onClick={() => onSubmit(reason.trim())}>
            {label}
          </Button>
        </>
      }
    >
      <p className="mb-3 text-sm text-ink-muted">{body}</p>
      <Field label="Reason" help="Needed. It is saved with the order.">
        <textarea className="input min-h-[64px]" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
      </Field>
    </Modal>
  );
}

function Attachments({ order, reload }: { order: OrderResponse; reload: () => void }) {
  const toast = useToast();
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  return (
    <section className="card p-4" aria-labelledby="att-h">
      <div className="flex items-center justify-between">
        <h2 id="att-h" className="h-section">
          Attachments
        </h2>
        {order.status !== 'CANCELLED' && (
          <Button variant="ghost" className="min-h-[40px]" loading={busy} onClick={() => ref.current?.click()}>
            <Paperclip className="h-4 w-4" /> Attach file
          </Button>
        )}
        <input
          ref={ref}
          type="file"
          className="hidden"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (!f) return;
            setBusy(true);
            try {
              const form = new FormData();
              form.append('file', f);
              await upload(`/orders/${order.id}/attachments`, form);
              toast.ok('File attached');
              reload();
            } catch (err) {
              toast.error(err);
            } finally {
              setBusy(false);
            }
          }}
        />
      </div>
      <ul className="mt-2 space-y-1 text-sm">
        {order.bill && (
          <li>
            <Link href={`/bills/${order.bill.id}`} className="text-navy-700 underline-offset-2 hover:underline">
              Bill {order.bill.billNo ?? ''} ({fmt(order.bill.billDate)})
            </Link>
          </li>
        )}
        {order.quotations.map((q) => (
          <li key={q.id}>
            <Link href={`/quotations/${q.id}`} className="text-navy-700 underline-offset-2 hover:underline">
              {q.number ? `Quotation ${q.number}` : 'Quotation'}
            </Link>
          </li>
        ))}
        {order.bill && (
          <li>
            <Link href={`/purchases/${order.bill.id}`} className="text-navy-700 underline-offset-2 hover:underline">
              All steps for this bill
            </Link>
          </li>
        )}
        {order.attachments.map((a) => (
          <li key={a.id}>
            <a href={`/api/orders/${order.id}/attachments/${a.id}`} target="_blank" rel="noreferrer" className="text-navy-700 underline-offset-2 hover:underline">
              {a.name}
            </a>{' '}
            <span className="text-xs text-ink-muted">({Math.ceil(a.size / 1024)} KB)</span>
          </li>
        ))}
        {!order.bill && !order.attachments.length && <li className="help">No files attached.</li>}
      </ul>
    </section>
  );
}

const ACTION_WORDS: Record<string, string> = {
  CREATE: 'made',
  EDIT: 'changed',
  UPDATE: 'changed',
  SUBMIT: 'sent for approval',
  RETURN: 'sent back',
  APPROVE: 'approved',
  AMEND: 'changed after approval',
  CANCEL: 'cancelled',
  EXPORT: 'downloaded',
  CLONE: 'copied',
};

function HistoryPanel({ order }: { order: OrderResponse }) {
  const [open, setOpen] = useState(false);
  const { data } = useSWR<{ id: string; action: string; user: string | null; at: string }[]>(open ? `/orders/${order.id}/history` : null, fetcher);
  return (
    <details className="card p-4" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary className="flex min-h-[32px] cursor-pointer list-none items-center gap-2">
        <History className="h-4 w-4 text-navy-700" />
        <span className="h-section">History</span>
        <span className="text-xs text-ink-muted">
          made by {order.createdByName ?? '—'}
          {order.approvedByName ? ` · approved by ${order.approvedByName}` : ''}
        </span>
      </summary>
      {order.revisions.length > 0 && (
        <ul className="mt-3 space-y-1 text-sm">
          {order.revisions.map((r) => (
            <li key={r.revision}>
              <span className="font-medium">R{r.revision}</span> · {fmt(r.createdAt)} · {r.reason} · was {inr(Number(r.grandTotal))}
            </li>
          ))}
        </ul>
      )}
      <ul className="mt-3 space-y-1 text-xs text-ink-muted">
        {(data ?? []).map((l) => (
          <li key={l.id}>
            {new Date(l.at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })} · {ACTION_WORDS[l.action] ?? l.action.toLowerCase()} · {l.user ?? 'the app'}
          </li>
        ))}
        {open && !data && <li>Loading…</li>}
      </ul>
    </details>
  );
}

/** S8: the purchase file. Quotation, workbook entries and the single PDF with every document of this purchase. */
function PurchaseFilePanel({ order, onChange }: { order: OrderResponse; onChange: () => Promise<unknown> }) {
  const { can } = useSession();
  return (
    <section className="card mt-4 p-4" aria-labelledby="pf-h">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="pf-h" className="h-section">
          Download everything
        </h2>
        <div className="flex flex-wrap gap-2">
          <ArrangeReports orderId={order.id} saved={(order.content as any)?.fileSections} canArrange={!!order.canArrangeFile} onSaved={() => onChange()} />
          <a href={`/api/orders/${order.id}/purchase-file.pdf`} target="_blank" rel="noreferrer" className="btn-primary min-h-[44px]">
            <FileDown className="h-4 w-4" /> PDF
          </a>
          <a href={`/api/orders/${order.id}/reports.xlsx`} className="btn-secondary min-h-[44px]">
            <FileSpreadsheet className="h-4 w-4" /> Excel
          </a>
        </div>
      </div>
      <p className="help mt-1">
        Quotation, bill, {order.type === 'WO' ? 'work order' : 'purchase order'} and workbook in one file. It is made fresh from the latest details each time you download it{order.canArrangeFile ? '. Use Arrange reports to change the order of the sections' : ''}.
      </p>

      <h3 className="mt-4 text-sm font-semibold">Quotations</h3>
      <EstimateList estimates={order.estimates} createUrl={`/orders/${order.id}/estimate`} canCreate={order.status !== 'CANCELLED' && can('createDraft')} canDelete={order.status !== 'CANCELLED' && can('createDraft') && (order.status !== 'APPROVED' || can('approve'))} onCreated={onChange} />

      <div className="mt-4 flex items-center gap-3 rounded-lg border border-line px-3 py-2 text-sm">
        <span className="min-w-0 flex-1">
          <span className="block font-medium">Workbook rows</span>
          <span className="block text-xs text-ink-muted">{order.workbookRows ? `${order.workbookRows} row${order.workbookRows === 1 ? '' : 's'}` : 'Filled in when the order is approved'}</span>
        </span>
        {order.workbookRows > 0 && (
          <Link href={`/workbook?orderId=${order.id}`} className="btn-ghost min-h-[40px]">
            Open
          </Link>
        )}
      </div>
    </section>
  );
}
