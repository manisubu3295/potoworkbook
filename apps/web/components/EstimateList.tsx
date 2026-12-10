'use client';
import { CheckCircle2, FileDown, Pencil, Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { displayDate } from '@pow/core';
import { api } from '@/lib/api';
import { useToast } from '@/components/toast';
import { Button, Money } from '@/components/ui';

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
export function EstimateList({ estimates, createUrl, canCreate, disabled, onCreated }: { estimates: EstimateRow[]; createUrl: string; canCreate: boolean; disabled?: boolean; onCreated?: () => Promise<unknown> }) {
  const router = useRouter();
  const toast = useToast();
  const [pct, setPct] = useState('');
  const [busy, setBusy] = useState(false);
  const bad = pct.trim() !== '' && (!/^-?\d+(\.\d{1,2})?$/.test(pct.trim()) || Number(pct) < -50 || Number(pct) > 200);

  const make = async () => {
    setBusy(true);
    try {
      const r = await api<{ id: string }>(createUrl, { method: 'POST', json: { marginPct: pct.trim() === '' ? null : Number(pct) } });
      await onCreated?.();
      router.push(`/estimates/${r.id}`);
    } catch (e) {
      toast.error(e);
      setBusy(false);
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
              </span>
            </li>
          ))}
        </ul>
      )}
      {canCreate && (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <label className="min-w-[150px] flex-1 sm:flex-none">
            <span className="mb-1 block text-sm font-medium">{estimates.length ? 'Another one at' : 'Rate'}</span>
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
          </label>
          <Button className="w-full sm:w-auto" variant={estimates.length ? 'secondary' : 'primary'} loading={busy} disabled={disabled || bad} onClick={make}>
            <Plus className="h-4 w-4" /> {estimates.length ? 'Make another estimate' : 'Make internal estimate'}
          </Button>
          <p className="help w-full">{bad ? 'Type a number between -50 and 200, for example 5.' : 'Leave it empty for the bill rate. Every item rate goes up by this percentage; you can still change any line after.'}</p>
        </div>
      )}
    </div>
  );
}
