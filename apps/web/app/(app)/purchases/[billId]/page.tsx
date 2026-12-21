'use client';
import clsx from 'clsx';
import { AlertTriangle, Building2, CheckCircle2, ChevronDown, ChevronLeft, FileDown, FileSpreadsheet, FileText, Loader2, Mail, MessageCircle, Pencil, Plus, Send, Upload } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import useSWR from 'swr';
import { displayDate } from '@pow/core';
import { api, fetcher } from '@/lib/api';
import { useSession } from '@/lib/session';
import { useToast } from '@/components/toast';
import { ArrangeReports } from '@/components/ReportSections';
import { PurchaseSteps } from '@/components/PurchaseSteps';
import { EstimateList, EstimateRow } from '@/components/EstimateList';
import { Button, EmptyState, Field, Modal, Money, NumberInput, SearchSelect, Skeleton, StatusBadge, Stepper } from '@/components/ui';

interface State {
  bill: { id: string; billNo: string | null; billDate: string | null; vendorName: string | null; grandTotal: string | null; status: string; orderType: 'PO' | 'WO' | null; entityId: string; siteId: string };
  site: { id: string; name: string } | null;
  order: { id: string; type: string; status: string; number: string | null } | null;
  estimates: EstimateRow[];
  entityQuotation: { id: string; status: string; number: string | null; issuerName: string; grandTotal: string; docDate: string; pricing: { basis: string; marginPct?: number } } | null;
  vendorQuotations: { id: string; status: string; vendorName: string | null; vendorGstin: string | null; number: string | null; date: string | null; grandTotal: string | null; flags: string[] }[];
  pendingFiles: { id: string; originalName: string; progress: number }[];
  requests: { id: string; vendorName: string; channel: string; createdAt: string }[];
  noQuotationReason: string | null;
  issuerOptions: { id: string; name: string; shortCode: string; gstin: string | null }[];
  gate: { ok: boolean; vendorQuotations: number; entityQuotations: number; internalEstimates: number };
  comparisonAvailable: boolean;
}

const fmt = (d: string | null) => displayDate(d) || '—';

/** S6 step: the quotation for one purchase (and any real store quotations), then the PO or WO. */
export default function PurchasePage() {
  const { billId } = useParams<{ billId: string }>();
  const router = useRouter();
  const toast = useToast();
  const { can } = useSession();
  const { data, error, mutate } = useSWR<State>(`/purchases/${billId}/quotations`, fetcher, {
    revalidateOnMount: true,
    refreshInterval: (d) => (d?.pendingFiles.length || d?.vendorQuotations.some((q) => q.status === 'EXTRACTING' || q.status === 'UPLOADED') ? 4000 : 0),
  });
  const [own, setOwn] = useState(false);
  const [request, setRequest] = useState(false);
  const [reason, setReason] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [generatingQuotes, setGeneratingQuotes] = useState(false);
  useEffect(() => {
    if (data && reason === null) setReason(data.noQuotationReason ?? '');
  }, [data, reason]);

  if (error) return <EmptyState title="Purchase not found" body={error.message} action={<Link href="/" className="btn-secondary">Back to sites</Link>} />;
  if (!data) return <Skeleton className="h-64" />;
  const b = data.bill;
  const type = b.orderType ?? 'PO';
  const editable = can('upload') && !data.order;
  const notChecked = b.status !== 'REVIEWED' && b.status !== 'PO_CREATED';

  const saveReason = async (r: string) => {
    try {
      await api(`/purchases/${billId}/no-quotation`, { method: 'PUT', json: { reason: r.trim() || null } });
      await mutate();
      toast.ok(r.trim() ? 'Reason saved' : 'Reason removed');
    } catch (e) {
      toast.error(e);
    }
  };

  const chooseType = async (t: 'PO' | 'WO') => {
    try {
      await api(`/purchases/${billId}/order-type`, { method: 'PUT', json: { type: t } });
      await mutate();
    } catch (e) {
      toast.error(e);
    }
  };

  const createOrder = async () => {
    if (!b.orderType) {
      toast.error(new Error('Choose Purchase Order or Work Order at the top first.'));
      return;
    }
    setCreating(true);
    try {
      const o = await api<{ id: string }>('/orders/from-bill', { method: 'POST', json: { billId, type } });
      router.push(`/orders/${o.id}`);
    } catch (e) {
      toast.error(e);
      setCreating(false);
    }
  };

  const orderWord = type === 'WO' ? 'work order' : 'purchase order';
  const quoteCount = data.vendorQuotations.length + data.pendingFiles.length + (data.entityQuotation ? 1 : 0);

  return (
    <div className="mx-auto max-w-3xl pb-36">
      <Stepper step={data.order ? 3 : 2} />
      {data.site && (
        <Link href={`/sites/${data.site.id}`} className="inline-flex min-h-[36px] items-center gap-1 text-sm text-ink-muted hover:text-navy-800">
          <ChevronLeft className="h-4 w-4" /> {data.site.name}
        </Link>
      )}
      <h1 className="h-page mt-1">Quotation</h1>

      <section className={`card mt-3 p-4 ${b.orderType ? '' : 'border-attention-ring bg-attention-bg'}`} aria-labelledby="type-h">
        <h2 id="type-h" className="h-section">
          {b.orderType ? 'This bill is for a' : 'Is this a Purchase Order or a Work Order?'}
        </h2>
        <div role="radiogroup" aria-labelledby="type-h" className="mt-2 grid grid-cols-2 gap-2">
          {(
            [
              ['PO', 'Purchase Order', 'Materials bought'],
              ['WO', 'Work Order', 'Machines, labour, work'],
            ] as const
          ).map(([k, label, help]) => (
            <button
              key={k}
              role="radio"
              aria-checked={b.orderType === k}
              disabled={!!data.order || !can('upload')}
              onClick={() => chooseType(k)}
              className={`flex min-h-[56px] flex-col items-center justify-center rounded-lg border px-2 transition disabled:cursor-not-allowed ${
                b.orderType === k ? 'border-navy-700 bg-navy-800 text-white' : 'border-line bg-white text-ink hover:border-navy-300'
              } ${data.order && b.orderType !== k ? 'opacity-40' : ''}`}
            >
              <span className="font-semibold">{label}</span>
              <span className={`text-xs ${b.orderType === k ? 'text-navy-100' : 'text-ink-muted'}`}>{help}</span>
            </button>
          ))}
        </div>
        {data.order && <p className="help mt-2">The order is made. To change the type, cancel the order first.</p>}
      </section>

<PurchaseSteps billId={billId} />

      {notChecked && (
        <p className="mt-4 rounded-lg border border-attention-ring bg-attention-bg px-3 py-2 text-sm">
          The items on this bill are not checked yet. <Link href={`/bills/${b.id}`} className="font-semibold underline">Check them first</Link>.
        </p>
      )}

      {/* 1. The quotation: the usual next step */}
      <section className="card mt-4 p-4" aria-labelledby="est-h">
        <h2 id="est-h" className="h-section">
          Quotation
        </h2>
        <p className="mt-1 text-sm text-ink-muted">Made from the items on this bill. You can make more than one, each at its own rate.</p>
        <EstimateList estimates={data.estimates} createUrl={`/purchases/${billId}/estimate`} canCreate={editable && can('createDraft')} canDelete={can('createDraft') && data.order?.status !== 'CANCELLED' && (data.order?.status !== 'APPROVED' || can('approve'))} disabled={notChecked} onCreated={() => mutate()} />
        {data.comparisonAvailable && (
          <a href={`/api/purchases/${billId}/comparison.pdf`} target="_blank" rel="noreferrer" className="btn-secondary mt-3">
            <FileDown className="h-4 w-4" /> Compare quotations (PDF)
          </a>
        )}
      </section>

      {data.order && (
        <section className="card mt-4 flex flex-wrap items-center gap-3 p-4" aria-label="Reports">
          <span className="min-w-0 flex-1">
            <span className="h-section block">Reports</span>
            <span className="text-sm text-ink-muted">Quotation, bill, {orderWord} and workbook in one file, made fresh from the latest details each time.</span>
          </span>
          <ArrangeReports orderId={data.order.id} canArrange={can('approve') && data.order.status !== 'CANCELLED'} />
          <a href={`/api/purchases/${billId}/purchase-file.pdf`} target="_blank" rel="noreferrer" className="btn-primary min-h-[44px]">
            <FileDown className="h-4 w-4" /> PDF
          </a>
          <a href={`/api/purchases/${billId}/reports.xlsx`} className="btn-secondary min-h-[44px]">
            <FileSpreadsheet className="h-4 w-4" /> Excel
          </a>
        </section>
      )}

      {/* 2. Real quotations from stores: optional */}
      <details className="card group mt-4" open={quoteCount > 0 || data.requests.length > 0 || undefined}>
        <summary className="flex min-h-[52px] cursor-pointer list-none items-center gap-2 px-4 py-3">
          <span className="h-section flex-1">Store quotations</span>
          <span className="text-sm text-ink-muted">{quoteCount ? `${quoteCount} attached` : 'Optional'}</span>
          <ChevronDown className="h-4 w-4 text-ink-muted transition group-open:rotate-180" />
        </summary>
        <div className="border-t border-line px-4 pb-4 pt-3">
          {editable && (
            <div className="flex flex-wrap gap-2">
              <Link href={`/scan?siteId=${b.siteId}&forBillId=${b.id}`} className="btn-secondary min-h-[44px]">
                <Upload className="h-4 w-4" /> Upload a quotation
              </Link>
              {!quoteCount && (
                <Button
                  variant="ghost"
                  className="min-h-[44px]"
                  loading={generatingQuotes}
                  onClick={async () => {
                    setGeneratingQuotes(true);
                    try {
                      await api(`/purchases/${billId}/generate-quotations`, { method: 'POST' });
                      await mutate();
                      toast.ok('Three quotations generated');
                    } catch (e) {
                      toast.error(e);
                    } finally {
                      setGeneratingQuotes(false);
                    }
                  }}
                >
                  <Plus className="h-4 w-4" /> Generate three quotations
                </Button>
              )}
              <Button variant="ghost" className="min-h-[44px]" onClick={() => setRequest(true)}>
                <Send className="h-4 w-4" /> Ask a store
              </Button>
              {!data.entityQuotation && data.issuerOptions.length > 0 && (
                <Button variant="ghost" className="min-h-[44px]" onClick={() => setOwn(true)}>
                  <Building2 className="h-4 w-4" /> From our other organisation
                </Button>
              )}
            </div>
          )}
          {!quoteCount && <p className="help mt-2">If a store gave you a quotation, upload it here.</p>}
          <ul className="mt-3 space-y-2">
            {data.pendingFiles.map((f) => (
              <li key={f.id} className="flex items-center gap-3 rounded-lg border border-line px-3 py-2 text-sm">
                <Loader2 className="h-4 w-4 animate-spin text-navy-700" />
                <span className="flex-1 truncate">{f.originalName}</span>
                <span className="text-xs text-ink-muted">Reading… {f.progress}%</span>
              </li>
            ))}
            {data.vendorQuotations.map((q) => (
              <li key={q.id}>
                <Link href={`/bills/${q.id}`} className="block rounded-lg border border-line px-3 py-2 hover:bg-navy-50/50">
                  <div className="flex items-center gap-3">
                    <FileText className="h-4 w-4 shrink-0 text-navy-700" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{q.vendorName ?? 'Store name not read'}</span>
                      <span className="block text-xs text-ink-muted">
                        {q.number ? `No. ${q.number} · ` : ''}
                        {fmt(q.date)}
                      </span>
                    </span>
                    <span className="text-right">
                      <Money value={q.grandTotal} className="block text-sm" />
                      {q.status === 'REVIEWED' || q.status === 'PO_CREATED' ? <span className="chip bg-ok-bg text-ok">Checked</span> : <StatusBadge status={q.status} />}
                    </span>
                  </div>
                  {q.flags.map((f) => (
                    <p key={f} className="mt-1.5 flex items-start gap-1.5 text-xs text-attention">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {f}
                    </p>
                  ))}
                </Link>
              </li>
            ))}
            {data.entityQuotation && (
              <li>
                <Link href={`/quotations/${data.entityQuotation.id}`} className="flex items-center gap-3 rounded-lg border border-line px-3 py-2 hover:bg-navy-50/50">
                  <Building2 className="h-4 w-4 shrink-0 text-navy-700" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{data.entityQuotation.issuerName}</span>
                    <span className="block text-xs text-ink-muted">
                      {data.entityQuotation.number ? `${data.entityQuotation.number} · ` : ''}{fmt(data.entityQuotation.docDate)}
                    </span>
                  </span>
                  <span className="text-right">
                    <Money value={data.entityQuotation.grandTotal} className="block text-sm" />
                    <span className={clsx('chip', data.entityQuotation.status === 'ISSUED' ? 'bg-ok-bg text-ok' : 'bg-navy-50 text-navy-700')}>{data.entityQuotation.status === 'ISSUED' ? 'Issued' : 'Not issued'}</span>
                  </span>
                </Link>
              </li>
            )}
          </ul>
          {data.requests.length > 0 && (
            <>
              <p className="mt-4 text-sm font-medium">Asked</p>
              <ul className="mt-2 space-y-1.5">
                {data.requests.map((r) => (
                  <li key={r.id} className="flex items-center gap-3 rounded-lg border border-line px-3 py-2 text-sm">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{r.vendorName}</span>
                      <span className="block text-xs text-ink-muted">
                        {fmt(r.createdAt)} · {r.channel === 'PRINT' ? 'Printed' : r.channel === 'EMAIL' ? 'Email' : 'WhatsApp'}
                      </span>
                    </span>
                    <a href={`/api/purchases/${billId}/requests/${r.id}/pdf`} target="_blank" rel="noreferrer" className="btn-ghost min-h-[40px] text-xs">
                      <FileDown className="h-4 w-4" /> Letter
                    </a>
                  </li>
                ))}
              </ul>
            </>
          )}
          <Field label="No quotation? Note why (optional)" className="mt-4">
            <textarea className="input min-h-[56px]" placeholder="Urgent at site, only one shop nearby" value={reason ?? ''} readOnly={!editable} onChange={(e) => setReason(e.target.value)} />
          </Field>
          {editable && (reason ?? '') !== (data.noQuotationReason ?? '') && (
            <Button variant="secondary" className="mt-2 min-h-[40px]" onClick={() => saveReason(reason ?? '')}>
              Save note
            </Button>
          )}
        </div>
      </details>

      <div className="fixed inset-x-0 bottom-[64px] z-20 border-t border-line bg-white/95 px-4 py-3 backdrop-blur md:bottom-0 md:left-60">
        <div className="mx-auto flex max-w-3xl flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
          <p className="flex-1 text-sm">
            {data.order ? (
              <span className="text-ink-muted">The {orderWord} is made.</span>
            ) : data.gate.ok ? (
              <span className="flex items-center gap-1.5 text-ok">
                <CheckCircle2 className="h-4 w-4" /> Ready for the {orderWord}
              </span>
            ) : (
              <span className="text-ink-muted">Make the quotation first.</span>
            )}
          </p>
          {data.order ? (
            <Link href={`/orders/${data.order.id}`} className="btn-primary w-full text-base sm:w-auto">
              Open {data.order.number ?? `the ${orderWord}`}
            </Link>
          ) : (
            <Button className="w-full text-base sm:w-auto" disabled={!data.gate.ok || notChecked || !can('createDraft')} loading={creating} onClick={createOrder}>
              Create {orderWord}
            </Button>
          )}
        </div>
      </div>

      {own && <OwnQuotation state={data} onClose={() => setOwn(false)} onDone={(id) => router.push(`/quotations/${id}`)} />}
      {request && <RequestQuotation billId={billId} onClose={() => setRequest(false)} onSent={() => mutate()} />}
    </div>
  );
}

function OwnQuotation({ state, onClose, onDone }: { state: State; onClose: () => void; onDone: (id: string) => void }) {
  const toast = useToast();
  const [issuer, setIssuer] = useState(state.issuerOptions.length === 1 ? state.issuerOptions[0].id : '');
  const [basis, setBasis] = useState<'BILL_RATE' | 'MARGIN' | 'OWN'>('BILL_RATE');
  const [margin, setMargin] = useState<number | null>(5);
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      open
      onClose={onClose}
      title="Quotation from our other organisation"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={busy}
            disabled={!issuer || (basis === 'MARGIN' && margin == null)}
            onClick={async () => {
              setBusy(true);
              try {
                const r = await api<{ id: string }>(`/purchases/${state.bill.id}/entity-quotation`, { method: 'POST', json: { issuerEntityId: issuer, basis, marginPct: basis === 'MARGIN' ? margin : undefined } });
                onDone(r.id);
              } catch (e) {
                toast.error(e);
                setBusy(false);
              }
            }}
          >
            Make quotation
          </Button>
        </>
      }
    >
      <Field label="Issued by" help="Printed on this organisation’s own letterhead and GSTIN, from Settings › Masters.">
        <SearchSelect ariaLabel="Issuing organisation" value={issuer} onChange={setIssuer} options={state.issuerOptions.map((e) => ({ value: e.id, label: e.name, hint: e.shortCode }))} placeholder="Pick organisation" />
      </Field>
      <fieldset className="mt-4">
        <legend className="label">Rates</legend>
        <div className="space-y-2">
          {(
            [
              ['BILL_RATE', 'Rates from the list', 'Items and rates as read from the uploaded PDF'],
              ['MARGIN', 'List rate plus margin', 'Your organisation adds its margin'],
              ['OWN', 'Own rates', 'Items from the list; type your own rates'],
            ] as const
          ).map(([k, l, h]) => (
            <label key={k} className={clsx('flex min-h-[56px] cursor-pointer items-center gap-3 rounded-lg border px-3 py-2', basis === k ? 'border-navy-600 bg-navy-50 ring-1 ring-navy-600' : 'border-line')}>
              <input type="radio" name="basis" checked={basis === k} onChange={() => setBasis(k)} className="h-4 w-4" />
              <span>
                <span className="block text-sm font-semibold">{l}</span>
                <span className="block text-xs text-ink-muted">{h}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {basis === 'MARGIN' && (
        <Field label="Margin %" className="mt-3">
          <NumberInput value={margin} onChange={setMargin} />
        </Field>
      )}
      <p className="help mt-4">The quotation carries today’s date and gets its number when you issue it. Every line, rate and term can be edited, before and after issuing.</p>
    </Modal>
  );
}

function RequestQuotation({ billId, onClose, onSent }: { billId: string; onClose: () => void; onSent: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ vendorName: '', phone: '', email: '', channel: 'WHATSAPP' as 'WHATSAPP' | 'EMAIL' | 'PRINT' });
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      open
      onClose={onClose}
      title="Request a quotation"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={busy}
            disabled={!f.vendorName.trim() || (f.channel === 'WHATSAPP' ? !f.phone.trim() : f.channel === 'EMAIL' ? !f.email.trim() : false)}
            onClick={async () => {
              setBusy(true);
              try {
                const r = await api<{ whatsappUrl?: string; mailtoUrl?: string; pdfUrl: string }>(`/purchases/${billId}/requests`, { method: 'POST', json: f });
                const url = f.channel === 'WHATSAPP' ? r.whatsappUrl : f.channel === 'EMAIL' ? r.mailtoUrl : `/api${r.pdfUrl}`;
                if (url) window.open(url, '_blank', 'noopener');
                onSent();
                onClose();
              } catch (e) {
                toast.error(e);
              } finally {
                setBusy(false);
              }
            }}
          >
            {f.channel === 'WHATSAPP' ? <MessageCircle className="h-4 w-4" /> : f.channel === 'EMAIL' ? <Mail className="h-4 w-4" /> : <FileDown className="h-4 w-4" />} {f.channel === 'WHATSAPP' ? 'Open WhatsApp' : f.channel === 'EMAIL' ? 'Open email' : 'Make request PDF'}
          </Button>
        </>
      }
    >
      <p className="mb-3 text-sm text-ink-muted">Sends the items read from the uploaded PDF, with blank rates, so the store can send its own quotation on its letterhead. Upload it here when it arrives. A printable request PDF is kept for each store.</p>
      <Field label="Store name">
        <input className="input" value={f.vendorName} onChange={(e) => setF({ ...f, vendorName: e.target.value })} autoFocus />
      </Field>
      <div role="radiogroup" aria-label="Send by" className="mt-3 grid grid-cols-3 gap-2">
        {(['WHATSAPP', 'EMAIL', 'PRINT'] as const).map((c) => (
          <button key={c} role="radio" aria-checked={f.channel === c} onClick={() => setF({ ...f, channel: c })} className={clsx('min-h-[44px] rounded-lg border text-sm font-medium', f.channel === c ? 'border-navy-600 bg-navy-50 text-navy-800' : 'border-line')}>
            {c === 'WHATSAPP' ? 'WhatsApp' : c === 'EMAIL' ? 'Email' : 'Print / PDF'}
          </button>
        ))}
      </div>
      {f.channel === 'PRINT' ? null : f.channel === 'WHATSAPP' ? (
        <Field label="Mobile number" className="mt-3" help="10-digit number">
          <input className="input" inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
        </Field>
      ) : (
        <Field label="Email" className="mt-3">
          <input className="input" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
        </Field>
      )}
    </Modal>
  );
}
