'use client';
import clsx from 'clsx';
import { CalendarRange, ChevronLeft, ChevronRight, FileDown, FilePlus2, FileSpreadsheet, Loader2, MapPin, Pencil, Upload } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import useSWR from 'swr';
import { displayDate } from '@pow/core';
import { api, fetcher } from '@/lib/api';
import { useFy } from '@/lib/fy';
import { useSession } from '@/lib/session';
import { useToast } from '@/components/toast';
import { Button, EmptyState, Field, Money, Skeleton, StatusBadge } from '@/components/ui';

interface SiteInfo {
  id: string;
  name: string;
  address: string | null;
  contact: string | null;
  billingName: string | null;
  billingAddress: string | null;
  billingGstin: string | null;
  billAddress: string | null;
  setupDone: boolean;
  district: { id: string; name: string; code: string };
  entity: { id: string; name: string; shortCode: string; address: string | null; gstin: string | null };
}
interface Purchase {
  id: string;
  status: string;
  vendorName: string | null;
  billNo: string | null;
  billDate: string | null;
  grandTotal: string | null;
  quotations: number;
  estimateNo: string | null;
  noQuotationReason: string | null;
  step: 'CHECK' | 'QUOTATION' | 'ORDER' | 'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED' | 'CANCELLED';
  order: { id: string; status: string; number: string | null; draftRef: string; type: string } | null;
  duplicateOfId: string | null;
}
interface Workspace {
  site: SiteInfo;
  pendingFiles: { id: string; originalName: string; progress: number }[];
  purchases: Purchase[];
  manualOrders: { id: string; status: string; number: string | null; draftRef: string; type: string; grandTotal: string; vendorName: string | null }[];
}

const STEP: Record<Purchase['step'], { label: string; tone: string; action: string }> = {
  CHECK: { label: 'Check the bill', tone: 'bg-attention-bg text-attention', action: 'Check' },
  QUOTATION: { label: 'Make estimate', tone: 'bg-attention-bg text-attention', action: 'Estimate' },
  ORDER: { label: 'Ready for order', tone: 'bg-navy-50 text-navy-700', action: 'Create order' },
  DRAFT: { label: 'Order draft', tone: 'bg-navy-50 text-navy-700', action: 'Open' },
  PENDING_APPROVAL: { label: 'Awaiting approval', tone: 'bg-attention-bg text-attention', action: 'Open' },
  APPROVED: { label: 'Approved', tone: 'bg-ok-bg text-ok', action: 'Open' },
  CANCELLED: { label: 'Cancelled', tone: 'bg-danger-bg text-danger', action: 'Open' },
};

const fmtDate = (d: string | null) => displayDate(d);

export default function SitePage() {
  return (
    <Suspense fallback={<Skeleton className="h-64" />}>
      <SiteWorkspace />
    </Suspense>
  );
}

/** Inside a site: first-time address setup, then Purchase Orders or Work Orders for the chosen year. */
function SiteWorkspace() {
  const { id } = useParams<{ id: string }>();
  const sp = useSearchParams();
  const router = useRouter();
  const { fy } = useFy();
  const { can, rememberPrefs, me } = useSession();
  const toast = useToast();
  const [type, setType] = useState<'PO' | 'WO'>(sp.get('type') === 'WO' ? 'WO' : sp.get('type') === 'PO' ? 'PO' : me?.prefs?.orderType === 'WO' ? 'WO' : 'PO');
  const [editing, setEditing] = useState(false);
  const { data, error, isLoading, mutate } = useSWR<Workspace>(`/workspace/sites/${id}?type=${type}${fy ? `&fy=${fy}` : ''}`, fetcher, {
    refreshInterval: (d) => (d?.pendingFiles.length || d?.purchases.some((p) => p.status === 'EXTRACTING') ? 4000 : 0),
  });

  useEffect(() => {
    if (data?.site) rememberPrefs({ siteId: data.site.id, districtId: data.site.district.id, entityId: data.site.entity.id });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.site.id]);

  const pick = (t: 'PO' | 'WO') => {
    setType(t);
    router.replace(`/sites/${id}?type=${t}`, { scroll: false });
    rememberPrefs({ orderType: t });
  };

  if (error) return <EmptyState title="Site not found" body="It may have been removed, or your account has no access to its district." action={<Link href="/" className="btn-secondary">Back to sites</Link>} />;
  if (isLoading || !data) return <Skeleton className="h-64" />;
  const s = data.site;

  if (!s.setupDone || editing)
    return (
      <SiteSetup
        site={s}
        first={!s.setupDone}
        canEdit={can('upload')}
        onCancel={s.setupDone ? () => setEditing(false) : undefined}
        onSaved={() => {
          mutate();
          setEditing(false);
          toast.ok(s.setupDone ? 'Addresses updated. New orders use them; existing orders keep theirs.' : 'Site is ready. These addresses fill every new order and quotation.');
        }}
      />
    );

  const list = data.purchases;
  return (
    <div className="animate-fadeUp space-y-5">
      <div>
        <Link href="/" className="inline-flex min-h-[36px] items-center gap-1 text-sm text-ink-muted hover:text-navy-800">
          <ChevronLeft className="h-4 w-4" /> All sites
        </Link>
        <div className="mt-1 flex flex-wrap items-end justify-between gap-2">
          <div className="min-w-0">
            <h1 className="h-page truncate">{s.name}</h1>
            <p className="flex items-center gap-1 text-sm text-ink-muted">
              <MapPin className="h-3.5 w-3.5" /> {s.district.name}
              {fy && (
                <>
                  <span className="mx-1">·</span>
                  <CalendarRange className="h-3.5 w-3.5" /> FY {fy}
                </>
              )}
            </p>
          </div>
        </div>
      </div>

      <details className="card group p-4">
        <summary className="flex min-h-[32px] cursor-pointer list-none items-center justify-between gap-2 text-sm">
          <span>
            <span className="font-semibold">Addresses</span>
            <span className="text-ink-muted"> · bill to {s.billingName || s.entity.name}</span>
          </span>
          <ChevronRight className="h-4 w-4 transition group-open:rotate-90" />
        </summary>
        <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-3">
          <div>
            <dt className="label">Billing name and address</dt>
            <dd className="whitespace-pre-line">
              {s.billingName || s.entity.name}
              {'\n'}
              {s.billingAddress}
              {s.billingGstin ? `\nGSTIN ${s.billingGstin}` : ''}
            </dd>
          </div>
          <div>
            <dt className="label">Site address (deliver to)</dt>
            <dd className="whitespace-pre-line">{s.address}</dd>
          </div>
          <div>
            <dt className="label">Send bills to</dt>
            <dd className="whitespace-pre-line">{s.billAddress || <span className="text-ink-faint">Same as billing address</span>}</dd>
          </div>
        </dl>
        {can('upload') && (
          <Button variant="ghost" className="-ml-2 mt-2" onClick={() => setEditing(true)}>
            <Pencil className="h-4 w-4" /> Edit addresses
          </Button>
        )}
      </details>

      <div role="tablist" aria-label="Order type" className="grid grid-cols-2 gap-2 rounded-xl bg-navy-50/70 p-1.5">
        {(
          [
            ['PO', 'Purchase Orders', 'Materials bought'],
            ['WO', 'Work Orders', 'Machines, labour, work'],
          ] as const
        ).map(([k, label, help]) => (
          <button
            key={k}
            role="tab"
            aria-selected={type === k}
            onClick={() => pick(k)}
            className={clsx('flex min-h-[56px] flex-col items-center justify-center rounded-lg px-2 transition', type === k ? 'bg-white text-navy-800 shadow-card' : 'text-ink-muted hover:text-navy-800')}
          >
            <span className="text-sm font-semibold sm:text-base">{label}</span>
            <span className="text-xs">{help}</span>
          </button>
        ))}
      </div>

      {can('upload') && (
        <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
          <Link href={`/scan?siteId=${s.id}&orderType=${type}`} className="flex min-h-[64px] items-center gap-3 rounded-2xl bg-navy-800 px-5 text-white shadow-lift transition hover:bg-navy-900">
            <Upload className="h-6 w-6" />
            <span className="flex-1">
              <span className="block font-semibold">Upload bill for a {type === 'PO' ? 'Purchase Order' : 'Work Order'}</span>
              <span className="block text-xs text-navy-100">Photo, PDF or Word file</span>
            </span>
            <ChevronRight className="h-5 w-5 opacity-70" />
          </Link>
          <Button
            variant="secondary"
            className="min-h-[64px]"
            onClick={async () => {
              try {
                const o = await api<{ id: string }>('/orders', { method: 'POST', json: { type, siteId: s.id } });
                router.push(`/orders/${o.id}`);
              } catch (e) {
                toast.error(e);
              }
            }}
          >
            <FilePlus2 className="h-5 w-5" /> {type} without a bill
          </Button>
        </div>
      )}

      {data.pendingFiles.length > 0 && (
        <ul className="card divide-y divide-line">
          {data.pendingFiles.map((f) => (
            <li key={f.id} className="flex min-h-[52px] items-center gap-3 px-4 py-2 text-sm">
              <Loader2 className="h-4 w-4 animate-spin text-navy-700" />
              <span className="min-w-0 flex-1 truncate">{f.originalName}</span>
              <span className="text-xs text-ink-muted">Reading… {f.progress}%</span>
            </li>
          ))}
        </ul>
      )}

      <section aria-label={type === 'PO' ? 'Purchases' : 'Work orders'}>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="h-section">
            {type === 'PO' ? 'Purchases' : 'Work'} in {fy ? `FY ${fy}` : 'all years'} <span className="font-normal text-ink-muted">({list.length + data.manualOrders.length})</span>
          </h2>
          {list.some((p) => p.order) || data.manualOrders.length ? (
            <span className="flex gap-1">
              <a href={`/api/purchase-files/export.xlsx?siteId=${s.id}&type=${type}${fy ? `&fy=${fy}` : ''}`} className="btn-ghost min-h-[40px] text-sm">
                <FileSpreadsheet className="h-4 w-4" /> Excel
              </a>
              <a href={`/api/purchase-files/export.pdf?siteId=${s.id}&type=${type}${fy ? `&fy=${fy}` : ''}`} target="_blank" rel="noreferrer" className="btn-ghost min-h-[40px] text-sm">
                <FileDown className="h-4 w-4" /> PDF
              </a>
            </span>
          ) : null}
        </div>
        {!list.length && !data.manualOrders.length ? (
          <EmptyState title={`No ${type === 'PO' ? 'purchase' : 'work'} bills yet`} body={`Upload the first bill for ${s.name}. Check it, make the estimate, then the ${type}.`} />
        ) : (
          <ul className="card divide-y divide-line">
            {list.map((p) => {
              const st = STEP[p.step];
              const href = p.step === 'CHECK' ? `/bills/${p.id}` : p.order && p.step !== 'CANCELLED' ? `/orders/${p.order.id}` : `/purchases/${p.id}`;
              return (
                <li key={p.id}>
                  <Link href={href} className="flex min-h-[68px] items-center gap-3 px-4 py-2.5 hover:bg-navy-50/50">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{p.vendorName || (p.status === 'EXTRACTING' ? 'Reading…' : 'Vendor not read yet')}</p>
                      <p className="truncate text-xs text-ink-muted">
                        {p.billNo ? `Bill ${p.billNo}` : 'Bill no. —'}
                        {p.billDate ? ` · ${fmtDate(p.billDate)}` : ''}
                        {p.order?.number ? ` · ${p.order.number}` : p.order ? ` · ${p.order.draftRef}` : ''}
                        {p.estimateNo ? ` · Est. ${p.estimateNo}` : ''}
                      </p>
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <Money value={p.grandTotal} className="text-sm" />
                      <span className={clsx('chip', st.tone)}>{st.label}</span>
                    </div>
                  </Link>
                </li>
              );
            })}
            {data.manualOrders.map((o) => (
              <li key={o.id}>
                <Link href={`/orders/${o.id}`} className="flex min-h-[68px] items-center gap-3 px-4 py-2.5 hover:bg-navy-50/50">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{o.vendorName || 'Vendor not filled in'}</p>
                    <p className="truncate text-xs text-ink-muted">
                      {o.number ?? o.draftRef} · made without a bill
                    </p>
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <Money value={o.grandTotal} className="text-sm" />
                    <StatusBadge status={o.status} />
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function SiteSetup({ site, first, canEdit, onSaved, onCancel }: { site: SiteInfo; first: boolean; canEdit: boolean; onSaved: () => void; onCancel?: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({
    billingName: site.billingName ?? site.entity.name,
    billingAddress: site.billingAddress ?? site.entity.address ?? '',
    billingGstin: site.billingGstin ?? site.entity.gstin ?? '',
    address: site.address ?? '',
    contact: site.contact ?? '',
    billAddress: site.billAddress ?? '',
  });
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  if (!canEdit)
    return <EmptyState title={`${site.name} is not set up yet`} body="Someone from the office needs to add the site's addresses first." action={<Link href="/" className="btn-secondary">Back to sites</Link>} />;
  return (
    <div className="mx-auto max-w-2xl animate-fadeUp">
      <Link href="/" className="inline-flex min-h-[36px] items-center gap-1 text-sm text-ink-muted hover:text-navy-800">
        <ChevronLeft className="h-4 w-4" /> All sites
      </Link>
      <h1 className="h-page mt-1">{first ? `Set up ${site.name}` : `Addresses for ${site.name}`}</h1>
      <p className="mt-1 text-sm text-ink-muted">
        {first
          ? 'Only once. These addresses are filled in automatically on every Purchase Order, Work Order and quotation for this site.'
          : 'Changes apply to new orders and quotations. Orders already made keep the addresses printed on them (you can edit those on each order).'}
      </p>
      <form
        className="mt-5 space-y-5"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await api(`/sites/${site.id}/setup`, { method: 'PUT', json: f });
            onSaved();
          } catch (err) {
            toast.error(err);
          } finally {
            setBusy(false);
          }
        }}
      >
        <fieldset className="card space-y-3 p-4">
          <legend className="h-section px-1">1. Billing (bill to)</legend>
          <p className="help -mt-1">Who the bills and orders are made out to.</p>
          <Field label="Billing name">
            <input className="input" value={f.billingName} onChange={set('billingName')} required />
          </Field>
          <Field label="Billing address">
            <textarea className="input min-h-[80px]" value={f.billingAddress} onChange={set('billingAddress')} required placeholder="Door no., street, town, district, PIN" />
          </Field>
          <Field label="Billing GSTIN (optional)" help="15 characters, e.g. 33ABCDE1234F1Z5">
            <input className="input uppercase" maxLength={15} value={f.billingGstin} onChange={(e) => setF({ ...f, billingGstin: e.target.value.toUpperCase() })} />
          </Field>
        </fieldset>
        <fieldset className="card space-y-3 p-4">
          <legend className="h-section px-1">2. Site (deliver to)</legend>
          <Field label="Site address">
            <textarea className="input min-h-[80px]" value={f.address} onChange={set('address')} required placeholder="e.g. Amrita Vidyalayam, Arani Road, Arani 632301" />
          </Field>
          <Field label="Site contact (optional)" help="Name and phone of the person in charge">
            <input className="input" value={f.contact} onChange={set('contact')} />
          </Field>
        </fieldset>
        <fieldset className="card space-y-3 p-4">
          <legend className="h-section px-1">3. Send bills to (optional)</legend>
          <Field label="Address for bills" help="Where vendors send bills and letters, if different from the billing address.">
            <textarea className="input min-h-[64px]" value={f.billAddress} onChange={set('billAddress')} />
          </Field>
        </fieldset>
        <div className="sticky bottom-[72px] z-10 flex gap-2 bg-white/90 py-3 backdrop-blur md:bottom-0">
          {onCancel && (
            <Button type="button" variant="secondary" onClick={onCancel}>
              Cancel
            </Button>
          )}
          <Button type="submit" className="flex-1 text-base" loading={busy}>
            {first ? 'Save and open the site' : 'Save addresses'}
          </Button>
        </div>
      </form>
    </div>
  );
}
