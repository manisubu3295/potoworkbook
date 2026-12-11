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
  code: string | null;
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
  orderType: 'PO' | 'WO' | null;
  /** 1, 2, 3 ... in date order */
  serial: number;
  /** the uploaded file's own name, as the site staff named it */
  fileName: string | null;
}
interface Workspace {
  site: SiteInfo;
  pendingFiles: { id: string; originalName: string; progress: number }[];
  purchases: Purchase[];
  manualOrders: { id: string; status: string; number: string | null; draftRef: string; type: string; grandTotal: string; vendorName: string | null }[];
}

const STEP: Record<Purchase['step'], { label: string; tone: string; action: string }> = {
  CHECK: { label: 'Check the bill', tone: 'bg-attention-bg text-attention', action: 'Check' },
  QUOTATION: { label: 'Make quotation', tone: 'bg-attention-bg text-attention', action: 'Quotation' },
  ORDER: { label: 'Ready for order', tone: 'bg-navy-50 text-navy-700', action: 'Create order' },
  DRAFT: { label: 'Order draft', tone: 'bg-navy-50 text-navy-700', action: 'Open' },
  PENDING_APPROVAL: { label: 'Waiting for approval', tone: 'bg-attention-bg text-attention', action: 'Open' },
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
  const { can, rememberPrefs } = useSession();
  const toast = useToast();
  const [editing, setEditing] = useState(sp.get('edit') === '1');
  const { data, error, isLoading, mutate } = useSWR<Workspace>(`/workspace/sites/${id}${fy ? `?fy=${fy}` : ''}`, fetcher, {
    refreshInterval: (d) => (d?.pendingFiles.length || d?.purchases.some((p) => p.status === 'EXTRACTING') ? 4000 : 0),
  });

  useEffect(() => {
    if (data?.site) rememberPrefs({ siteId: data.site.id, districtId: data.site.district.id, entityId: data.site.entity.id });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.site.id]);

  const withoutBill = async (type: 'PO' | 'WO') => {
    try {
      const o = await api<{ id: string }>('/orders', { method: 'POST', json: { type, siteId: data!.site.id } });
      router.push(`/orders/${o.id}`);
    } catch (e) {
      toast.error(e);
    }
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
          toast.ok(s.setupDone ? 'Site details updated. New orders use them; existing orders keep theirs.' : 'Site is ready. These details fill every new order.');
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
            <h1 className="h-page truncate">
              {s.name} {s.code && <span className="chip ml-1 align-middle bg-navy-50 text-navy-700">{s.code}</span>}
            </h1>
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

      {!s.code && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-attention-ring bg-attention-bg px-4 py-3 text-sm">
          <span className="min-w-0 flex-1">Add a site code (e.g. KK). Orders are numbered with it: AV/KK/01.</span>
          {can('upload') && (
            <Button variant="secondary" className="min-h-[40px]" onClick={() => setEditing(true)}>
              Add code
            </Button>
          )}
        </div>
      )}

      <details className="card group p-4">
        <summary className="flex min-h-[32px] cursor-pointer list-none items-center justify-between gap-2 text-sm">
          <span>
            <span className="font-semibold">Site details</span>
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
            <Pencil className="h-4 w-4" /> Edit site details
          </Button>
        )}
      </details>

      {can('upload') && (
        <div className="space-y-2">
          <Link href={`/scan?siteId=${s.id}`} className="flex min-h-[64px] items-center gap-3 rounded-2xl bg-navy-800 px-5 text-white shadow-lift transition hover:bg-navy-900">
            <Upload className="h-6 w-6" />
            <span className="flex-1">
              <span className="block font-semibold">Upload bill</span>
              <span className="block text-xs text-navy-100">Photo, PDF or Word file. You choose Purchase Order or Work Order when you open it.</span>
            </span>
            <ChevronRight className="h-5 w-5 opacity-70" />
          </Link>
          <div className="flex flex-wrap gap-2 text-sm">
            <span className="self-center text-ink-muted">No bill?</span>
            <Button variant="ghost" className="min-h-[40px]" onClick={() => withoutBill('PO')}>
              <FilePlus2 className="h-4 w-4" /> Purchase Order
            </Button>
            <Button variant="ghost" className="min-h-[40px]" onClick={() => withoutBill('WO')}>
              <FilePlus2 className="h-4 w-4" /> Work Order
            </Button>
          </div>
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

      <section aria-label="Bills">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="h-section">
            Bills in {fy ? `FY ${fy}` : 'all years'} <span className="font-normal text-ink-muted">({list.length + data.manualOrders.length})</span>
          </h2>
          {list.some((p) => p.order) || data.manualOrders.length ? (
            <span className="flex gap-1">
              <a href={`/api/purchase-files/export.xlsx?siteId=${s.id}${fy ? `&fy=${fy}` : ''}`} className="btn-ghost min-h-[40px] text-sm">
                <FileSpreadsheet className="h-4 w-4" /> Excel
              </a>
              <a href={`/api/purchase-files/export.pdf?siteId=${s.id}${fy ? `&fy=${fy}` : ''}`} target="_blank" rel="noreferrer" className="btn-ghost min-h-[40px] text-sm">
                <FileDown className="h-4 w-4" /> PDF
              </a>
            </span>
          ) : null}
        </div>
        {!list.length && !data.manualOrders.length ? (
          <EmptyState title="No bills yet" body={`Upload the first bill for ${s.name}. Open it, choose Purchase Order or Work Order, check the items, then make the order.`} />
        ) : (
          <ul className="card divide-y divide-line">
            {list.map((p) => {
              const st = STEP[p.step];
              // every bill opens its own page: bill, quotation, order, workbook and stock in one place
              const href = `/purchases/${p.id}`;
              const typeChip = p.order?.type ?? p.orderType;
              return (
                <li key={p.id}>
                  <Link href={href} className="flex min-h-[68px] items-center gap-3 px-4 py-2.5 hover:bg-navy-50/50">
                    <span className="w-7 shrink-0 text-right text-sm font-semibold tabular-nums text-ink-muted">{p.serial}.</span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{p.fileName || p.vendorName || 'Bill'}</p>
                      <p className="truncate text-xs text-ink-muted">
                        {p.vendorName ? `${p.vendorName} · ` : p.status === 'EXTRACTING' ? 'Reading… · ' : ''}
                        {p.billNo ? `Bill ${p.billNo}` : 'Bill no. —'}
                        {p.billDate ? ` · ${fmtDate(p.billDate)}` : ''}
                        {p.order?.number ? ` · ${p.order.number}` : p.order ? ` · ${p.order.draftRef}` : ''}
                        {p.estimateNo ? ` · Quotation ${p.estimateNo}` : ''}
                      </p>
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <Money value={p.grandTotal} className="text-sm" />
                      <span className="flex gap-1">
                        <span className={clsx('chip', typeChip ? 'bg-navy-50 text-navy-700' : 'bg-attention-bg text-attention')}>{typeChip ?? 'PO or WO?'}</span>
                        <span className={clsx('chip', st.tone)}>{st.label}</span>
                      </span>
                    </div>
                  </Link>
                </li>
              );
            })}
            {data.manualOrders.map((o) => (
              <li key={o.id}>
                <Link href={`/orders/${o.id}`} className="flex min-h-[68px] items-center gap-3 px-4 py-2.5 hover:bg-navy-50/50">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{o.vendorName || 'Shop not filled in'}</p>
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
    name: site.name,
    code: site.code ?? '',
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
      <h1 className="h-page mt-1">{first ? `Set up ${site.name}` : `Site details: ${site.name}`}</h1>
      <p className="mt-1 text-sm text-ink-muted">
        {first
          ? 'Only once. The site code and these addresses are filled in automatically on every Purchase Order and Work Order for this site.'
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
          <legend className="h-section px-1">1. Site</legend>
          <Field label="Site name" help='Several projects in one city can each be a site, e.g. "Chennai - Kelambakkam", "Chennai - Kovur".'>
            <input className="input" value={f.name} onChange={set('name')} required maxLength={200} />
          </Field>
          <Field label="Site code" help="2 or 3 letters, used in order numbers: AV/KK/03. e.g. KK for Kanyakumari, MAD for Madurai.">
            <input
              className="input w-32 uppercase tracking-wider"
              value={f.code}
              onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3) })}
              required
              minLength={2}
              maxLength={3}
              pattern="[A-Z]{2,3}"
              autoCapitalize="characters"
            />
          </Field>
          {!first && site.code && f.code !== site.code && <p className="help text-attention">Orders already numbered keep their old code. New numbers use {f.code || '…'}.</p>}
        </fieldset>
        <fieldset className="card space-y-3 p-4">
          <legend className="h-section px-1">2. Billing (bill to)</legend>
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
          <legend className="h-section px-1">3. Site address (deliver to)</legend>
          <Field label="Site address">
            <textarea className="input min-h-[80px]" value={f.address} onChange={set('address')} required placeholder="e.g. Amrita Vidyalayam, Arani Road, Arani 632301" />
          </Field>
          <Field label="Site contact (optional)" help="Name and phone of the person in charge">
            <input className="input" value={f.contact} onChange={set('contact')} />
          </Field>
        </fieldset>
        <fieldset className="card space-y-3 p-4">
          <legend className="h-section px-1">4. Send bills to (optional)</legend>
          <Field label="Address for bills" help="Where shops send bills and letters, if different from the billing address.">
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
            {first ? 'Save and open the site' : 'Save site details'}
          </Button>
        </div>
      </form>
    </div>
  );
}
