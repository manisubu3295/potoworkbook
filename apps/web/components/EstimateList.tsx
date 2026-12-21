'use client';
import { CheckCircle2, FileDown, Pencil, Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import useSWR from 'swr';
import { displayDate } from '@pow/core';
import { api, fetcher } from '@/lib/api';
import { useToast } from '@/components/toast';
import { Button, Money, SearchSelect } from '@/components/ui';

export interface EstimateRow {
  id: string;
  number: string | null;
  grandTotal: string;
  createdAt: string;
  rates: string;
}

/**
 * The internal estimates of one purchase, and a box to make another one at the bill rate plus (or minus)
 * a percentage the user types. Each estimate is on the organisation's own letterhead and marked internal.
 */
export function EstimateList({ estimates, createUrl, canCreate, canDelete = false, disabled, onCreated }: { estimates: EstimateRow[]; createUrl: string; canCreate: boolean; canDelete?: boolean; disabled?: boolean; onCreated?: () => Promise<unknown> }) {
  const router = useRouter();
  const toast = useToast();
  const [pct, setPct] = useState('');
  const [shopName, setShopName] = useState('');
  const [design, setDesign] = useState('');
  const [chooseColor, setChooseColor] = useState(false);
  const [draftColor, setDraftColor] = useState('#2456a6');
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const { data: shopData, error: shopError } = useSWR<{ shops: { name: string; address: string | null }[] }>(estimates.length ? `/estimates/${estimates[0].id}` : null, fetcher);
  const bad = pct.trim() !== '' && (!/^-?\d+(\.\d{1,2})?$/.test(pct.trim()) || Number(pct) < -50 || Number(pct) > 200);

  const make = async () => {
    setBusy(true);
    try {
      const r = await api<{ id: string }>(createUrl, { method: 'POST', json: { marginPct: estimates.length && pct.trim() !== '' ? Number(pct) : null, ...(estimates.length && shopName ? { sourceShopName: shopName } : {}), ...(design ? { draftLayout: Number(design) } : {}), ...(chooseColor ? { draftColor } : {}) } });
      await onCreated?.();
      router.push(`/estimates/${r.id}`);
    } catch (e) {
      toast.error(e);
      setBusy(false);
    }
  };

  const remove = async (e: EstimateRow) => {
    if (!window.confirm(`Delete quotation ${e.number}? This cannot be undone.`)) return;
    setDeleting(e.id);
    try {
      await api(`/estimates/${e.id}`, { method: 'DELETE' });
      toast.ok('Quotation deleted');
      await onCreated?.();
      router.refresh();
    } catch (error) {
      toast.error(error);
    } finally {
      setDeleting(null);
    }
  };

  return (
    <div>
      {estimates.length > 0 && (
        <ul className="mt-3 divide-y divide-line rounded-lg border border-line">
          {estimates.map((e) => (
            <li key={e.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
              <CheckCircle2 className="h-5 w-5 shrink-0 text-ok" />
              <span className="min-w-0 flex-1">
                <span className="block font-medium tabular-nums">{e.number}</span>
                <span className="block text-sm text-ink-muted">
                  {e.rates} · {displayDate(e.createdAt)}
                </span>
              </span>
              <Money value={e.grandTotal} className="font-semibold" />
              <span className="flex gap-1">
                <Link href={`/estimates/${e.id}`} className="btn-ghost min-h-[44px] px-3" aria-label={`Open ${e.number}`}>
                  <Pencil className="h-4 w-4" /> Open
                </Link>
                <a href={`/api/estimates/${e.id}/pdf`} target="_blank" rel="noreferrer" className="btn-ghost min-h-[44px] px-3" aria-label={`PDF of ${e.number}`}>
                  <FileDown className="h-4 w-4" /> PDF
                </a>
                {canDelete && <button type="button" className="btn-ghost min-h-[44px] px-3 text-danger" disabled={deleting === e.id} onClick={() => remove(e)} aria-label={`Delete ${e.number}`}>
                  <Trash2 className="h-4 w-4" /> {deleting === e.id ? 'Deleting…' : 'Delete'}
                </button>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {canCreate && (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          {estimates.length > 0 && <div className="min-w-[200px] flex-1">
            <span className="mb-1 block text-sm font-medium">Shop</span>
            <SearchSelect ariaLabel="Shop" value={shopName} options={(shopData?.shops ?? []).map((shop) => ({ value: shop.name, label: shop.name, hint: shop.address ?? undefined }))} onChange={setShopName} disabled={disabled || !shopData} placeholder={shopError ? 'Shops unavailable' : !shopData ? 'Loading shops...' : 'Select a shop'} />
          </div>}
          {estimates.length > 0 && <label className="min-w-[150px] flex-1 sm:flex-none">
            <span className="mb-1 block text-sm font-medium">Rate</span>
            <span className="flex items-center gap-2">
              <span className="whitespace-nowrap text-sm text-ink-muted">Bill rate +</span>
              <input
                className="input w-24 text-right tabular-nums"
                inputMode="decimal"
                placeholder="0"
                value={pct}
                aria-label="Percentage added to the bill rate"
                aria-invalid={bad || undefined}
                onChange={(ev) => setPct(ev.target.value)}
              />
              <span className="text-sm text-ink-muted">%</span>
            </span>
          </label>}
          <label className="min-w-[170px] flex-1 sm:flex-none">
            <span className="mb-1 block text-sm font-medium">Quotation template (optional)</span>
            <select className="input" value={design} onChange={(ev) => setDesign(ev.target.value)} disabled={disabled}>
              <option value="">This site’s saved template</option>
              {Array.from({ length: 50 }, (_, i) => <option key={i} value={i}>Design {i + 1}</option>)}
            </select>
          </label>
          <div className="min-w-[170px] flex-1 sm:flex-none">
            <span className="mb-1 block text-sm font-medium">Template color (optional)</span>
            {chooseColor ? (
              <div className="flex gap-2">
                <input type="color" className="input h-11 min-w-16 cursor-pointer p-1" value={draftColor} aria-label="Quotation template color" onChange={(ev) => setDraftColor(ev.target.value)} disabled={disabled} />
                <button type="button" className="btn-ghost min-h-[44px] px-2 text-xs" onClick={() => setChooseColor(false)} disabled={disabled}>Use site color</button>
              </div>
            ) : (
              <button type="button" className="btn-secondary min-h-[44px] w-full" onClick={() => setChooseColor(true)} disabled={disabled}>Choose color</button>
            )}
          </div>
          <p className="help w-full">{design ? 'The selected design becomes this site’s saved template and must be unused by other sites.' : 'Uses this site’s unique saved design. A first quotation assigns an unused layout automatically.'}{chooseColor ? ' The chosen color is saved with this site’s template.' : ''}</p>
          <Button className="w-full sm:w-auto" variant={estimates.length ? 'secondary' : 'primary'} loading={busy} disabled={disabled || bad} onClick={make}>
            <Plus className="h-4 w-4" /> {estimates.length ? 'Make another quotation' : 'Make quotation'}
          </Button>
          {estimates.length > 0 && <p className="help w-full">{bad ? 'Type a number between -50 and 200, for example 5.' : 'Leave the rate empty to use the bill rate.'}</p>}
        </div>
      )}
    </div>
  );
}
