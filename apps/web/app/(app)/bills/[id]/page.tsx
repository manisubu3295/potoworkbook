'use client';
import clsx from 'clsx';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Image as ImageIcon,
  Lock,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  Undo2,
} from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import useSWR from 'swr';
import { checkGstin, ExtractedBill, FieldBox, Override } from '@pow/core';
import { api, ApiError, fetcher } from '@/lib/api';
import { clearDraft, loadDraft, saveDraft } from '@/lib/offline';
import { useSession } from '@/lib/session';
import { useToast } from '@/components/toast';
import { BillViewer } from '@/components/review/BillViewer';
import { BillData, HEADER_FIELDS, inr, Line, lineKey, metaFor, newId, same, totals, withIds } from '@/components/review/model';
import { Button, Field, Modal, NumberInput, PageHeader, SearchSelect, Skeleton, StatusBadge, Stepper } from '@/components/ui';

interface BillResponse {
  id: string;
  status: string;
  kind: 'BILL' | 'QUOTATION';
  path: 'RULES' | 'OCR' | 'AI' | 'MANUAL' | null;
  pages: number[];
  data: BillData;
  extraction: ExtractedBill | null;
  gate: { ok: boolean; missing: string[]; problems: string[] } | null;
  siteId: string;
  districtId: string;
  orderId: string | null;
  orderType: 'PO' | 'WO' | null;
  forBillId: string | null;
  updatedAt: string;
  file: { id: string; originalName: string; note: string | null; status: string; error: string | null };
  site: { id: string; name: string } | null;
  district: { id: string; name: string; code: string; stateCode: string } | null;
  duplicateOf: { id: string; billNo: string; status: string; createdAt: string; vendorName: string | null } | null;
  confidenceThreshold: number;
  aiAvailable: boolean;
  canEdit: boolean;
  /** the date alone may be corrected (Admins, Viewers), even once an order is made or approved */
  canEditDate?: boolean;
  logs: { path: string; gateOk: boolean; detail: any; createdAt: string }[];
}

const PATH_TEXT: Record<string, string> = {
  RULES: 'Read from the PDF',
  OCR: 'Read from the scan',
  AI: 'Read automatically',
  MANUAL: 'Could not be read reliably — please type or check the values',
};

export default function ReviewPage() {
  const { id } = useParams<{ id: string }>();
  const { data: bill, error, mutate } = useSWR<BillResponse>(`/bills/${id}`, fetcher, { revalidateOnFocus: false });
  if (error) return <p className="text-sm text-danger">{(error as ApiError).message}</p>;
  if (!bill) return <ReviewSkeleton />;
  return <Review key={bill.id} bill={bill} reload={() => mutate()} />;
}

function ReviewSkeleton() {
  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      <Skeleton className="h-[40vh] lg:h-[80vh]" />
      <div className="space-y-3">
        <Skeleton className="h-10 w-2/3" />
        <Skeleton className="h-40" />
        <Skeleton className="h-64" />
      </div>
    </div>
  );
}

function Review({ bill, reload }: { bill: BillResponse; reload: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const { me } = useSession();
  const [data, setDataRaw] = useState<BillData>(() => withIds(bill.data));
  const [history, setHistory] = useState<BillData[]>([]);
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'offline' | 'error'>('saved');
  const [focusBox, setFocusBox] = useState<FieldBox | null>(null);
  const [showImage, setShowImage] = useState(true);
  const [moreHeader, setMoreHeader] = useState(false);
  const [override, setOverride] = useState<{ key: string; label: string; computed: number; lineId?: string } | null>(null);
  const [openLine, setOpenLine] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [done, setDone] = useState<{ suggestVendor: any } | null>(bill.status === 'REVIEWED' ? { suggestVendor: null } : null);
  const [dupConfirm, setDupConfirm] = useState<{ message: string; id?: string; billNo?: string; status?: string } | null>(null);
  const editable = bill.canEdit;
  const extraction = bill.extraction;
  const threshold = bill.confidenceThreshold;
  const dirty = useRef(false);

  // local draft newer than the server copy (phone slept, network dropped): restore it
  useEffect(() => {
    loadDraft<BillData>(bill.id).then((d) => {
      if (d && d.savedAt > new Date(bill.updatedAt).getTime() && editable) {
        setDataRaw(withIds(d.data));
        dirty.current = true;
        toast.info('Restored changes saved on this device.');
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setData = useCallback((fn: (d: BillData) => BillData, opts: { snapshot?: boolean } = { snapshot: true }) => {
    setDataRaw((prev) => {
      if (opts.snapshot) setHistory((h) => [...h.slice(-49), prev]);
      dirty.current = true;
      return fn(prev);
    });
  }, []);
  const undo = () => {
    setHistory((h) => {
      if (!h.length) return h;
      setDataRaw(h[h.length - 1]);
      dirty.current = true;
      return h.slice(0, -1);
    });
  };

  // auto-save: device first, then server
  useEffect(() => {
    if (!dirty.current || !editable) return;
    saveDraft(bill.id, data);
    setSaveState('saving');
    const h = setTimeout(async () => {
      try {
        await api(`/bills/${bill.id}`, { method: 'PUT', json: { data } });
        dirty.current = false;
        await clearDraft(bill.id);
        setSaveState('saved');
      } catch (e) {
        setSaveState(e instanceof ApiError && e.status === 0 ? 'offline' : 'error');
      }
    }, 1200);
    return () => clearTimeout(h);
  }, [data, bill.id, editable]);

  const t = useMemo(() => totals(data), [data]);
  const confirmed = useMemo(() => new Set(data.confirmed ?? []), [data.confirmed]);

  /**
   * Amber only where a person should look: read with low confidence, not edited or confirmed yet.
   * When the bill passed the arithmetic check (lines, GST and total agree with the printed total),
   * the numbers are proven by the totals, so they stay quiet. Optional fields that were not on the bill stay quiet too.
   */
  const NUMERIC = /:(qty|rate|amount|gstRate|discountPct)$/;
  const REQUIRED = /^header\.(vendorName|billNo|billDate)$|:description$/;
  const fieldInfo = (key: string, current: unknown) => {
    const m = metaFor(extraction, key);
    const edited = m.original !== undefined && !same(m.original, current);
    const low = m.confidence != null && m.confidence < threshold;
    const provenByTotals = !!bill.gate?.ok && NUMERIC.test(key) && !edited;
    const notOnBill = (m.original == null || m.original === '') && !REQUIRED.test(key);
    const attention = editable && low && !edited && !provenByTotals && !notOnBill && !confirmed.has(key);
    return { ...m, edited, attention };
  };

  // fields that need attention, plus required ones that are empty
  const attentionKeys = useMemo(() => {
    const keys: string[] = [];
    for (const f of HEADER_FIELDS) {
      const k = `header.${f.key}`;
      if (fieldInfo(k, (data.header as any)[f.key]).attention) keys.push(k);
    }
    data.lines.forEach((l) => {
      for (const f of ['description', 'qty', 'rate', 'amount', 'gstRate', 'hsn', 'unit'] as const) {
        const k = lineKey(l.id, f);
        if (fieldInfo(k, (l as any)[f]).attention) keys.push(k);
      }
    });
    return keys;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, extraction, threshold, confirmed]);

  const cleanKeys = useMemo(() => {
    const keys: string[] = [];
    for (const f of HEADER_FIELDS) keys.push(`header.${f.key}`);
    data.lines.forEach((l) => ['description', 'qty', 'rate', 'amount', 'gstRate', 'hsn', 'unit'].forEach((f) => keys.push(lineKey(l.id, f))));
    return keys.filter((k) => !attentionKeys.includes(k) && !confirmed.has(k));
  }, [data.lines, attentionKeys, confirmed]);

  const confirm = (keys: string[]) => setData((d) => ({ ...d, confirmed: [...new Set([...(d.confirmed ?? []), ...keys])] }));

  const setHeader = (k: string, v: string | null) => setData((d) => ({ ...d, header: { ...d.header, [k]: v } }));
  /** Date-only correction when the rest of the bill is locked: saved straight away, on its own. */
  const dateOnly = !editable && !!bill.canEditDate;
  const saveDateOnly = async (v: string) => {
    setDataRaw((d) => ({ ...d, header: { ...d.header, billDate: v || null } }));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || v.slice(0, 4) < '2000') return; // half-typed
    try {
      await api(`/bills/${bill.id}/date`, { method: 'PUT', json: { billDate: v } });
      toast.ok('Date saved');
    } catch (e) {
      toast.error(e);
    }
  };
  const setLine = (lid: string, patch: Partial<Line>) => setData((d) => ({ ...d, lines: d.lines.map((l) => (l.id === lid ? { ...l, ...patch } : l)) }));
  const removeLine = (lid: string) => {
    const before = data;
    setData((d) => ({ ...d, lines: d.lines.filter((l) => l.id !== lid) }));
    toast.ok('Line deleted', { undo: () => setDataRaw(before) });
  };
  const duplicateLine = (lid: string) =>
    setData((d) => {
      const i = d.lines.findIndex((l) => l.id === lid);
      const copy = { ...d.lines[i], id: newId(), amountOverride: undefined };
      return { ...d, lines: [...d.lines.slice(0, i + 1), copy, ...d.lines.slice(i + 1)] };
    });
  const moveLine = (lid: string, dir: -1 | 1) =>
    setData((d) => {
      const i = d.lines.findIndex((l) => l.id === lid);
      const j = i + dir;
      if (j < 0 || j >= d.lines.length) return d;
      const lines = [...d.lines];
      [lines[i], lines[j]] = [lines[j], lines[i]];
      return { ...d, lines };
    });
  const addLine = () => {
    const nid = newId();
    const last = data.lines[data.lines.length - 1];
    setData((d) => ({ ...d, lines: [...d.lines, { id: nid, description: '', unit: last?.unit ?? null, gstRate: last?.gstRate ?? null, qty: null, rate: null, amount: null }] }));
    setOpenLine(nid);
  };

  const printed = data.printed?.grandTotal ?? null;
  const diff = printed != null ? Math.round((t.grandTotal - printed) * 100) / 100 : 0;
  const showDiff = printed != null && Math.abs(diff) >= 0.01 && !data.totalChoice && !data.overrides?.grandTotal;

  const gstin = data.header.vendorGstin ? checkGstin(data.header.vendorGstin) : null;

  async function markReviewed(confirmDuplicate = false) {
    setReviewing(true);
    try {
      const r = await api<{ suggestVendor: any }>(`/bills/${bill.id}/review`, { method: 'POST', json: { data, confirmDuplicate } });
      dirty.current = false;
      await clearDraft(bill.id);
      setDone({ suggestVendor: r.suggestVendor });
      setDupConfirm(null);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setDupConfirm({ message: e.message, ...(e.body?.duplicateOf ?? {}) });
      else toast.error(e);
    } finally {
      setReviewing(false);
    }
  }

  async function readAgain() {
    try {
      toast.info('Reading the bill again…');
      await api(`/bills/${bill.id}/read-again`, { method: 'POST' });
      await clearDraft(bill.id);
      reload();
    } catch (e) {
      toast.error(e);
    }
  }

  async function download() {
    try {
      const r = await api<{ url: string }>(`/files/${bill.file.id}/download`);
      window.open(r.url.startsWith('http') ? r.url : r.url, '_blank', 'noopener');
    } catch (e) {
      toast.error(e);
    }
  }

  if (done) return <Done bill={bill} data={data} total={t.grandTotal} suggestVendor={done.suggestVendor} onEdit={async () => {
    await api(`/bills/${bill.id}/reopen`, { method: 'POST' }).catch(toast.error);
    setDone(null);
    reload();
  }} />;

  const attentionCount = attentionKeys.length;
  return (
    <div className="pb-40">
      <Stepper step={1} />
      <PageHeader
        back={
          bill.kind !== 'QUOTATION' && (
            <Link href={`/purchases/${bill.id}`} className="mb-1 inline-flex min-h-[36px] items-center gap-1 text-sm text-ink-muted hover:text-navy-800">
              ‹ All steps for this bill
            </Link>
          )
        }
        title={data.header.vendorName || 'Check bill'}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge status={bill.status} />
            {bill.kind === 'QUOTATION' && <span className="chip bg-navy-50 text-navy-700">Quotation</span>}
            <span>{[bill.site?.name, bill.district?.name].filter(Boolean).join(', ')}</span>
            {bill.pages.length > 0 && <span>· page {bill.pages.join(', ')} of {bill.file.originalName}</span>}
          </span>
        }
        actions={
          editable ? (
            <>
              <Button variant="ghost" onClick={undo} disabled={!history.length} aria-label="Undo last change">
                <Undo2 className="h-4 w-4" /> Undo
              </Button>
              <span className={clsx('self-center text-xs', saveState === 'error' ? 'text-danger' : 'text-ink-muted')} aria-live="polite">
                {saveState === 'saving' ? 'Saving…' : saveState === 'offline' ? 'Offline — saved on this phone' : saveState === 'error' ? 'Not saved — retrying' : 'All changes saved'}
              </span>
            </>
          ) : undefined
        }
      />

      {/* banners: only what needs attention */}
      <div className="mb-4 space-y-2">
        {bill.duplicateOf && (
          <Banner tone="attention" icon={Copy}>
            This may be a bill already uploaded: <Link className="font-semibold underline" href={`/bills/${bill.duplicateOf.id}`}>bill {bill.duplicateOf.billNo}</Link> from {new Date(bill.duplicateOf.createdAt).toLocaleDateString('en-IN')}. Check it is not the same bill.
          </Banner>
        )}
        {bill.path === 'MANUAL' && (
          <Banner tone="attention" icon={AlertTriangle}>
            {bill.file.status === 'FAILED' ? 'The file could not be read. Please type the bill in.' : 'Some values could not be read clearly. Please check them against the bill.'}
            {bill.gate?.problems?.length ? <span className="mt-1 block text-xs">{bill.gate.problems.slice(0, 3).join(' · ')}</span> : null}
            {editable && bill.aiAvailable && (
              <button className="mt-2 inline-flex items-center gap-1 text-sm font-semibold text-navy-800 underline" onClick={readAgain}>
                <Sparkles className="h-4 w-4" /> Try reading it again
              </button>
            )}
          </Banner>
        )}
        {showDiff && (
          <Banner tone="attention" icon={AlertTriangle}>
            <span className="font-semibold">The total does not match by {inr(Math.abs(diff))}.</span> The bill says {inr(printed)}, the items add up to {inr(t.grandTotal)}.
            {editable && (
              <span className="mt-2 flex flex-wrap gap-2">
                <button className="btn-secondary min-h-[36px] px-3 text-sm" onClick={() => setData((d) => ({ ...d, totalChoice: 'PRINTED', overrides: { ...d.overrides, grandTotal: { value: printed!, reason: 'Printed total on the bill' } } }))}>
                  Use {inr(printed)} (on the bill)
                </button>
                <button className="btn-secondary min-h-[36px] px-3 text-sm" onClick={() => setData((d) => ({ ...d, totalChoice: 'COMPUTED' }))}>
                  Use {inr(t.grandTotal)} (items added up)
                </button>
              </span>
            )}
          </Banner>
        )}
        {editable && (attentionCount > 0 || cleanKeys.length > 0) && (
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-white px-4 py-3">
            <p className="flex-1 text-sm">
              {attentionCount > 0 ? (
                <>
                  <span className="font-semibold text-attention">{attentionCount} field{attentionCount > 1 ? 's' : ''}</span> need{attentionCount > 1 ? '' : 's'} a look (marked orange). The rest was read clearly.
                </>
              ) : (
                'All fields were read clearly.'
              )}
            </p>
            {cleanKeys.length > 0 && (
              <Button variant="secondary" className="min-h-[40px]" onClick={() => confirm(cleanKeys)}>
                <Check className="h-4 w-4" /> Accept the rest
              </Button>
            )}
          </div>
        )}
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        {/* bill image: top on phones (collapsible), left and sticky on desktop */}
        <div className="lg:sticky lg:top-20 lg:self-start">
          <button className="btn-ghost mb-2 -ml-2 lg:hidden" onClick={() => setShowImage((s) => !s)} aria-expanded={showImage}>
            <ImageIcon className="h-4 w-4" /> {showImage ? 'Hide bill image' : 'Show bill image'}
          </button>
          <div className={clsx(!showImage && 'hidden lg:block')}>
            <div className="lg:hidden">
              <BillViewer fileId={bill.file.id} pages={bill.pages.length ? bill.pages : [1]} box={focusBox} onDownload={download} compact />
            </div>
            <div className="hidden lg:block">
              <BillViewer fileId={bill.file.id} pages={bill.pages.length ? bill.pages : [1]} box={focusBox} onDownload={download} />
            </div>
          </div>
          {bill.file.note && <p className="mt-2 text-xs text-ink-muted">Note from upload: {bill.file.note}</p>}
          {bill.path && <p className="mt-1 text-xs text-ink-faint">{PATH_TEXT[bill.path]}</p>}
        </div>

        <div className="min-w-0 space-y-5">
          {/* header */}
          <section className="card p-4" aria-labelledby="hdr">
            <h2 id="hdr" className="h-section mb-3">
              Bill details
            </h2>
            <div className="grid gap-4 sm:grid-cols-2">
              {HEADER_FIELDS.filter((f) => !f.more || moreHeader).map((f) => {
                const k = `header.${f.key}`;
                const v = (data.header as any)[f.key] ?? '';
                const info = fieldInfo(k, v);
                const required = ['vendorName', 'billNo', 'billDate'].includes(f.key);
                const gstErr = f.key === 'vendorGstin' && v && gstin && !gstin.valid ? (gstin.formatOk ? 'This GST number looks wrong: one letter or number is probably misread.' : 'A GST number has 15 characters, e.g. 33ABCDE1234F1Z5.') : null;
                return (
                  <FieldShell
                    key={f.key}
                    label={f.label + (required ? '' : '')}
                    info={info}
                    help={gstErr ?? (f.key === 'vendorGstin' && gstin?.valid ? `${gstin.stateName} · valid` : f.help)}
                    error={!!gstErr || (required && !v && editable)}
                    className={f.wide ? 'sm:col-span-2' : undefined}
                    onConfirm={() => confirm([k])}
                  >
                    <input
                      className={clsx('input', info.attention && 'input-attention', gstErr && 'border-danger')}
                      type={f.key === 'billDate' ? 'date' : 'text'}
                      max={f.key === 'billDate' ? new Date().toISOString().slice(0, 10) : undefined}
                      value={v ?? ''}
                      readOnly={!editable && !(dateOnly && f.key === 'billDate')}
                      autoCapitalize={['vendorGstin', 'partyGstin', 'vehicleNo'].includes(f.key) ? 'characters' : undefined}
                      inputMode={f.key === 'vendorPhone' ? 'tel' : undefined}
                      onFocus={() => setFocusBox(info.box ?? null)}
                      onChange={(e) => (dateOnly && f.key === 'billDate' ? saveDateOnly(e.target.value) : setHeader(f.key, ['vendorGstin', 'partyGstin'].includes(f.key) ? e.target.value.toUpperCase() : e.target.value))}
                    />
                  </FieldShell>
                );
              })}
            </div>
            <button className="btn-ghost mt-2 -ml-2 text-sm" onClick={() => setMoreHeader((m) => !m)} aria-expanded={moreHeader}>
              <ChevronDown className={clsx('h-4 w-4 transition', moreHeader && 'rotate-180')} />
              {moreHeader ? 'Fewer details' : 'More details (address, vehicle, e-invoice)'}
            </button>
          </section>

          {/* lines */}
          <section className="card p-4" aria-labelledby="lines">
            <div className="mb-3 flex items-center justify-between">
              <h2 id="lines" className="h-section">
                Items <span className="font-normal text-ink-muted">({data.lines.length})</span>
              </h2>
              {editable && (
                <Button variant="secondary" className="min-h-[40px]" onClick={addLine}>
                  <Plus className="h-4 w-4" /> Add line
                </Button>
              )}
            </div>
            {!data.lines.length && <p className="rounded-lg bg-navy-50/60 p-4 text-sm text-ink-muted">No items yet. Tap “Add line” and type the first item from the bill.</p>}
            <ul className="space-y-2">
              {data.lines.map((l, i) => (
                <LineCard
                  key={l.id}
                  line={l}
                  index={i}
                  count={data.lines.length}
                  amount={t.lineAmounts[i]}
                  open={openLine === l.id}
                  editable={editable}
                  info={(f, v) => fieldInfo(lineKey(l.id, f), v)}
                  onToggle={() => setOpenLine(openLine === l.id ? null : l.id)}
                  onChange={(p) => setLine(l.id, p)}
                  onFocusField={(f) => setFocusBox(metaFor(extraction, lineKey(l.id, f)).box ?? null)}
                  onConfirm={(f) => confirm([lineKey(l.id, f)])}
                  onDelete={() => removeLine(l.id)}
                  onDuplicate={() => duplicateLine(l.id)}
                  onMove={(d) => moveLine(l.id, d)}
                  onOverride={() => setOverride({ key: `line:${l.id}`, label: `Amount of line ${i + 1}`, computed: t.lineAmounts[i], lineId: l.id })}
                />
              ))}
            </ul>
          </section>

          {/* charges */}
          <section className="card p-4" aria-labelledby="charges">
            <div className="mb-2 flex items-center justify-between">
              <h2 id="charges" className="h-section">
                Other charges
              </h2>
              {editable && (
                <Button variant="ghost" className="min-h-[40px]" onClick={() => setData((d) => ({ ...d, charges: [...d.charges, { label: 'Transport', amount: 0, taxable: true, gstRate: null }] }))}>
                  <Plus className="h-4 w-4" /> Add charge
                </Button>
              )}
            </div>
            <p className="help -mt-1 mb-2">Transport, loading, labour and similar charges printed below the items.</p>
            {data.charges.map((c, i) => (
              <div key={i} className="mb-2 grid grid-cols-[1fr_120px_auto_auto] items-center gap-2">
                <input aria-label="Charge name" className="input" value={c.label} readOnly={!editable} onChange={(e) => setData((d) => ({ ...d, charges: d.charges.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) }))} />
                <NumberInput aria-label="Charge amount" value={c.amount} disabled={!editable} onChange={(v) => setData((d) => ({ ...d, charges: d.charges.map((x, j) => (j === i ? { ...x, amount: v ?? 0 } : x)) }))} />
                <label className="flex min-h-[44px] items-center gap-1.5 text-xs">
                  <input type="checkbox" className="h-4 w-4" checked={c.taxable} disabled={!editable} onChange={(e) => setData((d) => ({ ...d, charges: d.charges.map((x, j) => (j === i ? { ...x, taxable: e.target.checked } : x)) }))} />
                  GST
                </label>
                {editable && (
                  <button aria-label="Delete charge" className="rounded-lg p-2.5 text-ink-muted hover:text-danger" onClick={() => {
                    const before = data;
                    setData((d) => ({ ...d, charges: d.charges.filter((_, j) => j !== i) }));
                    toast.ok('Charge deleted', { undo: () => setDataRaw(before) });
                  }}>
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
            ))}
          </section>

          {/* tax and totals */}
          <section className="card p-4" aria-labelledby="tax">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 id="tax" className="h-section">
                GST and totals
              </h2>
              <div role="radiogroup" aria-label="Shop in the same state or another state" className="flex rounded-lg bg-navy-50/70 p-1 text-sm">
                {(['INTRA', 'INTER'] as const).map((s) => (
                  <button
                    key={s}
                    role="radio"
                    aria-checked={t.supplyType === s}
                    disabled={!editable}
                    onClick={() => setData((d) => ({ ...d, supplyType: s }))}
                    className={clsx('min-h-[36px] rounded-md px-3', t.supplyType === s ? 'bg-white font-semibold text-navy-800 shadow-card' : 'text-ink-muted')}
                  >
                    {s === 'INTRA' ? 'Same state (CGST + SGST)' : 'Other state (IGST)'}
                  </button>
                ))}
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="table-base min-w-[420px]">
                <thead>
                  <tr>
                    <th>GST %</th>
                    <th className="!text-right">Before GST</th>
                    {t.supplyType === 'INTRA' ? (
                      <>
                        <th className="!text-right">CGST</th>
                        <th className="!text-right">SGST</th>
                      </>
                    ) : (
                      <th className="!text-right">IGST</th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {t.taxRows.map((r) => (
                    <tr key={r.rate}>
                      <td>{r.rate}%</td>
                      {(['taxable', ...(t.supplyType === 'INTRA' ? ['cgst', 'sgst'] : ['igst'])] as const).map((f) => {
                        const k = `tax.${r.rate}.${f}`;
                        const locked = t.overridden.includes(k);
                        return (
                          <td key={f} className="text-right tabular-nums">
                            <button
                              disabled={!editable}
                              className="inline-flex items-center gap-1 rounded px-1 hover:bg-navy-50 disabled:hover:bg-transparent"
                              onClick={() => setOverride({ key: k, label: `${f.toUpperCase()} at ${r.rate}%`, computed: (r as any)[f] })}
                              title={locked ? `Typed by hand: ${data.overrides?.[k]?.reason}` : 'Tap to change'}
                            >
                              {locked && <Lock className="h-3 w-3 text-navy-700" aria-label="Typed by hand" />}
                              {inr((r as any)[f])}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <dl className="mt-3 space-y-1 text-sm">
              <Row label="Items" value={inr(t.itemsTotal)} />
              {t.chargesTotal !== 0 && <Row label="Charges" value={inr(t.chargesTotal)} />}
              <Row label="Total GST" value={inr(t.totalTax)} />
              <Row
                label="Round off"
                value={inr(t.roundOff)}
                locked={t.overridden.includes('roundOff')}
                onClick={editable ? () => setOverride({ key: 'roundOff', label: 'Round off', computed: t.roundOff }) : undefined}
              />
              <Row
                label="Grand total"
                value={inr(t.grandTotal)}
                strong
                locked={t.overridden.includes('grandTotal')}
                hint={printed != null && Math.abs(printed - t.grandTotal) >= 0.01 ? `Printed: ${inr(printed)}` : undefined}
                onClick={editable ? () => setOverride({ key: 'grandTotal', label: 'Grand total', computed: t.grandTotal }) : undefined}
              />
            </dl>
            <Field label="Amount in words" className="mt-3" help="Filled in from the total. You can change it.">
              <textarea className="input min-h-[64px]" value={data.amountInWords ?? t.amountInWords} readOnly={!editable} onChange={(e) => setData((d) => ({ ...d, amountInWords: e.target.value }), { snapshot: false })} />
            </Field>
            {data.amountInWords && editable && (
              <button className="btn-ghost -ml-2 mt-1 text-sm" onClick={() => setData((d) => ({ ...d, amountInWords: null }))}>
                <RotateCcw className="h-4 w-4" /> Use generated words
              </button>
            )}
          </section>
        </div>
      </div>

      {/* sticky footer: totals and the one primary action */}
      <div className="fixed inset-x-0 bottom-[64px] z-20 border-t border-line bg-white/95 backdrop-blur md:bottom-0 md:left-60">
        <div className="mx-auto flex max-w-6xl items-center gap-x-5 gap-y-2 px-4 py-2.5 sm:py-3">
          <div className="hidden gap-4 text-sm text-ink-muted sm:flex">
            <span>
              Before GST <b className="tabular-nums text-ink">{inr(t.taxable)}</b>
            </span>
            <span>
              GST <b className="tabular-nums text-ink">{inr(t.totalTax)}</b>
            </span>
          </div>
          <div className="min-w-0 sm:ml-auto sm:text-right">
            <span className="block text-xs text-ink-muted">Grand total</span>
            <span className="block truncate text-base font-semibold tabular-nums text-navy-900 sm:text-lg">{inr(t.grandTotal)}</span>
          </div>
          {editable && (
            <Button className="ml-auto shrink-0 sm:ml-0" loading={reviewing} onClick={() => markReviewed(false)}>
              <CheckCircle2 className="h-4 w-4" /> <span className="sm:hidden">Save bill</span>
              <span className="hidden sm:inline">Looks good — save bill</span>
            </Button>
          )}
        </div>
      </div>

      <OverrideModal
        target={override}
        current={override ? (override.lineId ? data.lines.find((l) => l.id === override.lineId)?.amountOverride : data.overrides?.[override.key]) : undefined}
        onClose={() => setOverride(null)}
        onSave={(o) => {
          if (!override) return;
          if (override.lineId) setLine(override.lineId, { amountOverride: o ?? undefined });
          else
            setData((d) => {
              const next = { ...(d.overrides ?? {}) };
              if (o) next[override.key] = o;
              else delete next[override.key];
              return { ...d, overrides: next, totalChoice: override.key === 'grandTotal' && !o ? null : d.totalChoice };
            });
          setOverride(null);
        }}
        user={me?.name}
      />

      <Modal
        open={!!dupConfirm}
        onClose={() => setDupConfirm(null)}
        title="Already uploaded"
        footer={
          <>
            {dupConfirm?.id ? (
              <Link href={`/bills/${dupConfirm.id}`} className="btn-primary min-h-[44px]" onClick={() => setDupConfirm(null)}>
                Open that bill
              </Link>
            ) : (
              <Button variant="secondary" onClick={() => setDupConfirm(null)}>
                Go back
              </Button>
            )}
            <Button variant="secondary" loading={reviewing} onClick={() => markReviewed(true)}>
              Keep both
            </Button>
          </>
        }
      >
        <p className="text-sm text-ink-soft">{dupConfirm?.message}</p>
      </Modal>
    </div>
  );
}

function Banner({ tone, icon: Icon, children }: { tone: 'attention' | 'danger'; icon: any; children: React.ReactNode }) {
  return (
    <div className={clsx('flex gap-3 rounded-xl border px-4 py-3 text-sm', tone === 'attention' ? 'border-attention-ring bg-attention-bg text-ink' : 'border-danger/30 bg-danger-bg')}>
      <Icon className={clsx('mt-0.5 h-5 w-5 shrink-0', tone === 'attention' ? 'text-attention' : 'text-danger')} aria-hidden />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function Row({ label, value, strong, locked, hint, onClick }: { label: string; value: string; strong?: boolean; locked?: boolean; hint?: string; onClick?: () => void }) {
  return (
    <div className={clsx('flex items-center justify-between gap-3', strong && 'border-t border-line pt-2 text-base font-semibold')}>
      <dt className="text-ink-soft">
        {label}
        {hint && <span className="ml-2 text-xs font-normal text-ink-muted">{hint}</span>}
      </dt>
      <dd>
        {onClick ? (
          <button className="inline-flex items-center gap-1 rounded px-1 tabular-nums hover:bg-navy-50" onClick={onClick} title="Tap to change">
            {locked && <Lock className="h-3.5 w-3.5 text-navy-700" aria-label="Typed by hand" />}
            {value}
          </button>
        ) : (
          <span className="tabular-nums">{value}</span>
        )}
      </dd>
    </div>
  );
}

/** Wraps a field: amber when unsure, navy dot when edited, the originally read value as a hint, a tick to confirm. */
function FieldShell({
  label,
  info,
  help,
  error,
  className,
  children,
  onConfirm,
}: {
  label: string;
  info: { attention: boolean; edited: boolean; original: unknown };
  help?: string | null;
  error?: boolean;
  className?: string;
  children: React.ReactNode;
  onConfirm: () => void;
}) {
  return (
    <div className={className}>
      <div className="mb-1 flex items-center gap-1.5">
        <span className={clsx('text-sm font-medium', error ? 'text-danger' : 'text-ink-soft')}>{label}</span>
        {info.edited && <span className="h-2 w-2 rounded-full bg-navy-700" aria-label="Edited" title="Edited" />}
        {info.attention && (
          <button className="ml-auto inline-flex min-h-[28px] items-center gap-1 rounded-md px-2 text-xs font-semibold text-attention hover:bg-attention-bg" onClick={onConfirm}>
            <Check className="h-3.5 w-3.5" /> Looks right
          </button>
        )}
      </div>
      {children}
      {info.edited && info.original != null && info.original !== '' && <p className="help">Read as: {String(info.original)}</p>}
      {!info.edited && help && <p className={clsx('help', error && 'text-danger')}>{help}</p>}
    </div>
  );
}

function LineCard({
  line,
  index,
  count,
  amount,
  open,
  editable,
  info,
  onToggle,
  onChange,
  onFocusField,
  onConfirm,
  onDelete,
  onDuplicate,
  onMove,
  onOverride,
}: {
  line: Line;
  index: number;
  count: number;
  amount: number;
  open: boolean;
  editable: boolean;
  info: (f: string, v: unknown) => { attention: boolean; edited: boolean; original: unknown };
  onToggle: () => void;
  onChange: (p: Partial<Line>) => void;
  onFocusField: (f: string) => void;
  onConfirm: (f: string) => void;
  onDelete: () => void;
  onDuplicate: () => void;
  onMove: (d: -1 | 1) => void;
  onOverride: () => void;
}) {
  const fields = ['description', 'hsn', 'unit', 'qty', 'rate', 'discountPct', 'gstRate', 'amount'] as const;
  const needs = fields.some((f) => info(f, (line as any)[f]).attention);
  const lump = line.qty == null || line.rate == null;
  const qtyRate = !lump && line.amount != null && Math.abs(amount - (line.amount ?? 0)) >= 0.5 && !line.amountOverride;
  return (
    <li className={clsx('rounded-xl border', needs || qtyRate ? 'border-attention-ring' : 'border-line', open && 'ring-1 ring-navy-200')}>
      <button className="flex w-full min-h-[56px] items-start gap-3 px-3 py-2 text-left" onClick={onToggle} aria-expanded={open}>
        <span className="mt-0.5 w-6 shrink-0 text-xs tabular-nums text-ink-faint">{index + 1}</span>
        <span className="min-w-0 flex-1">
          <span className={clsx('block truncate text-sm font-medium', !line.description && 'text-ink-faint')}>{line.description || 'New item — tap to fill in'}</span>
          <span className="block text-xs text-ink-muted">
            {lump ? 'Lump sum' : `${line.qty} ${line.unit ?? ''} × ${inr(line.rate)}`}
            {line.discountPct ? ` − ${line.discountPct}%` : ''}
            {line.gstRate != null ? ` · GST ${line.gstRate}%` : ' · GST rate missing'}
            {line.hsn ? ` · HSN ${line.hsn}` : ''}
          </span>
          {qtyRate && <span className="block text-xs font-medium text-attention">Printed amount {inr(line.amount)} ≠ qty × rate</span>}
        </span>
        <span className="flex shrink-0 items-center gap-1 text-sm font-semibold tabular-nums">
          {line.amountOverride && <Lock className="h-3.5 w-3.5 text-navy-700" aria-label="Amount typed by hand" />}
          {inr(amount)}
        </span>
      </button>
      {open && (
        <div className="space-y-3 border-t border-line px-3 py-3">
          <LineField label="Description" i={info('description', line.description)} onConfirm={() => onConfirm('description')}>
            <input className={clsx('input', info('description', line.description).attention && 'input-attention')} value={line.description} readOnly={!editable} onFocus={() => onFocusField('description')} onChange={(e) => onChange({ description: e.target.value })} autoFocus={!line.description} />
          </LineField>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <LineField label="Qty" i={info('qty', line.qty)} onConfirm={() => onConfirm('qty')}>
              <NumberInput decimals={3} value={line.qty} disabled={!editable} attention={info('qty', line.qty).attention} onFocus={() => onFocusField('qty')} onChange={(v) => onChange({ qty: v })} />
            </LineField>
            <LineField label="Unit" i={info('unit', line.unit)} onConfirm={() => onConfirm('unit')}>
              <input className={clsx('input uppercase', info('unit', line.unit).attention && 'input-attention')} list="units" value={line.unit ?? ''} readOnly={!editable} onFocus={() => onFocusField('unit')} onChange={(e) => onChange({ unit: e.target.value.toUpperCase() || null })} />
            </LineField>
            <LineField label="Rate ₹" i={info('rate', line.rate)} onConfirm={() => onConfirm('rate')}>
              <NumberInput value={line.rate} disabled={!editable} attention={info('rate', line.rate).attention} onFocus={() => onFocusField('rate')} onChange={(v) => onChange({ rate: v })} />
            </LineField>
            <LineField label="Discount %" i={info('discountPct', line.discountPct)} onConfirm={() => onConfirm('discountPct')}>
              <NumberInput value={line.discountPct} disabled={!editable} onChange={(v) => onChange({ discountPct: v })} />
            </LineField>
            <LineField label="GST %" i={info('gstRate', line.gstRate)} onConfirm={() => onConfirm('gstRate')}>
              <select className={clsx('input', info('gstRate', line.gstRate).attention && 'input-attention')} value={line.gstRate ?? ''} disabled={!editable} onFocus={() => onFocusField('gstRate')} onChange={(e) => onChange({ gstRate: e.target.value === '' ? null : Number(e.target.value) })}>
                <option value="">—</option>
                {[0, 5, 12, 18, 28].map((r) => (
                  <option key={r} value={r}>
                    {r}%
                  </option>
                ))}
              </select>
            </LineField>
            <LineField label="HSN / SAC" i={info('hsn', line.hsn)} onConfirm={() => onConfirm('hsn')}>
              <input className={clsx('input', info('hsn', line.hsn).attention && 'input-attention')} inputMode="numeric" value={line.hsn ?? ''} readOnly={!editable} onFocus={() => onFocusField('hsn')} onChange={(e) => onChange({ hsn: e.target.value.replace(/\D/g, '') || null })} />
            </LineField>
            <LineField label={lump ? 'Amount ₹' : 'Printed amount ₹'} i={info('amount', line.amount)} onConfirm={() => onConfirm('amount')} className="col-span-2">
              <NumberInput value={line.amount} disabled={!editable} attention={info('amount', line.amount).attention} onFocus={() => onFocusField('amount')} onChange={(v) => onChange({ amount: v })} />
            </LineField>
          </div>
          {!lump && <p className="help -mt-1">Line amount is qty × rate{line.discountPct ? ' less discount' : ''} = {inr(amount)}. Leave qty or rate blank for a lump-sum line.</p>}
          {editable && (
            <div className="flex flex-wrap gap-1 pt-1">
              <Button variant="ghost" className="min-h-[40px] text-sm" onClick={onOverride}>
                <Lock className="h-4 w-4" /> {line.amountOverride ? 'Change the amount' : 'Type the amount'}
              </Button>
              <Button variant="ghost" className="min-h-[40px] text-sm" onClick={onDuplicate}>
                <Copy className="h-4 w-4" /> Duplicate
              </Button>
              <Button variant="ghost" className="min-h-[40px] text-sm" disabled={index === 0} onClick={() => onMove(-1)} aria-label="Move up">
                <ArrowUp className="h-4 w-4" />
              </Button>
              <Button variant="ghost" className="min-h-[40px] text-sm" disabled={index === count - 1} onClick={() => onMove(1)} aria-label="Move down">
                <ArrowDown className="h-4 w-4" />
              </Button>
              <Button variant="danger" className="ml-auto min-h-[40px] whitespace-nowrap text-sm" onClick={onDelete}>
                <Trash2 className="h-4 w-4" /> Delete
              </Button>
            </div>
          )}
          <datalist id="units">
            {['NOS', 'MTR', 'KG', 'LTR', 'DAY', 'HR', 'CFT', 'SQFT', 'BAG', 'SET', 'LS', 'TRIP'].map((u) => (
              <option key={u} value={u} />
            ))}
          </datalist>
        </div>
      )}
    </li>
  );
}

function LineField({ label, i, onConfirm, children, className }: { label: string; i: { attention: boolean; edited: boolean; original: unknown }; onConfirm: () => void; children: React.ReactNode; className?: string }) {
  return (
    <div className={className}>
      <div className="mb-1 flex items-center gap-1">
        <span className="text-xs font-medium text-ink-soft">{label}</span>
        {i.edited && <span className="h-1.5 w-1.5 rounded-full bg-navy-700" aria-label="Edited" />}
        {i.attention && (
          <button aria-label={`${label} looks right`} className="ml-auto rounded p-1 text-attention hover:bg-attention-bg" onClick={onConfirm}>
            <Check className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      {children}
      {i.edited && i.original != null && <p className="mt-0.5 truncate text-[11px] text-ink-muted">Read as: {String(i.original)}</p>}
    </div>
  );
}

function OverrideModal({
  target,
  current,
  onClose,
  onSave,
  user,
}: {
  target: { key: string; label: string; computed: number } | null;
  current: Override | undefined;
  onClose: () => void;
  onSave: (o: Override | null) => void;
  user?: string;
}) {
  const [value, setValue] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  useEffect(() => {
    setValue(current?.value ?? target?.computed ?? null);
    setReason(current?.reason ?? '');
  }, [target, current]);
  if (!target) return null;
  return (
    <Modal
      open
      onClose={onClose}
      title={`Change ${target.label.toLowerCase()} by hand`}
      footer={
        <>
          {current && (
            <Button variant="ghost" onClick={() => onSave(null)}>
              Use the worked-out figure
            </Button>
          )}
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={value == null || reason.trim().length < 3} onClick={() => onSave({ value: value!, reason: reason.trim(), by: user, at: new Date().toISOString() })}>
            Save
          </Button>
        </>
      }
    >
      <p className="mb-3 text-sm text-ink-muted">Calculated value: {inr(target.computed)}. An overridden value is marked with a lock everywhere, including on the order.</p>
      <Field label="Value ₹">
        <NumberInput value={value} onChange={setValue} autoFocus />
      </Field>
      <Field label="Reason" help="Why? e.g. “as printed on the bill”." className="mt-3">
        <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
    </Modal>
  );
}

function Done({ bill, data, total, suggestVendor, onEdit }: { bill: BillResponse; data: BillData; total: number; suggestVendor: any; onEdit: () => void }) {
  const toast = useToast();
  const [vendorAdded, setVendorAdded] = useState(false);
  return (
    <div className="mx-auto max-w-xl">
      <Stepper step={2} />
      <div className="card animate-fadeUp p-6 text-center">
        <CheckCircle2 className="mx-auto h-12 w-12 text-ok" aria-hidden />
        <h1 className="h-page mt-3">Bill checked</h1>
        <p className="mt-1 text-sm text-ink-muted">
          {data.header.vendorName} · Bill {data.header.billNo} · {inr(total)}
        </p>
        {suggestVendor && !vendorAdded && (
          <div className="mt-5 rounded-xl border border-line bg-navy-50/50 p-4 text-left">
            <p className="text-sm font-semibold">Add {suggestVendor.name} to vendors?</p>
            <p className="text-xs text-ink-muted">Saves typing next time. GSTIN {suggestVendor.gstin ?? 'not on bill'}.</p>
            <Button
              variant="secondary"
              className="mt-3 min-h-[40px]"
              onClick={async () => {
                try {
                  const v = await api<{ id: string }>('/vendors', { method: 'POST', json: { name: suggestVendor.name, gstin: suggestVendor.gstin || undefined, address: suggestVendor.address || undefined, phone: suggestVendor.phone || undefined } });
                  await api(`/bills/${bill.id}/vendor`, { method: 'POST', json: { vendorId: v.id } });
                  setVendorAdded(true);
                  toast.ok('Shop added');
                } catch (e) {
                  toast.error(e);
                }
              }}
            >
              <Plus className="h-4 w-4" /> Add vendor
            </Button>
          </div>
        )}
        <div className="mt-6 flex flex-col gap-2">
          {bill.kind === 'BILL' ? (
            <Link href={`/purchases/${bill.id}`} className="btn-primary text-base">
              {bill.orderId ? 'Open the purchase' : 'Next: quotation'}
            </Link>
          ) : bill.forBillId ? (
            <Link href={`/purchases/${bill.forBillId}`} className="btn-primary text-base">
              Back to the purchase
            </Link>
          ) : (
            <Link href="/bills?status=REVIEWED" className="btn-primary text-base">
              Back to bills
            </Link>
          )}
          <Link href={bill.siteId ? `/scan?siteId=${bill.siteId}${bill.orderType ? `&orderType=${bill.orderType}` : ''}` : '/scan'} className="btn-secondary">
            Scan next bill
          </Link>
          {bill.status !== 'PO_CREATED' && (
            <button className="btn-ghost" onClick={onEdit}>
              Edit this bill again
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
