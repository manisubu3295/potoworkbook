'use client';
import clsx from 'clsx';
import { ArrowDown, ArrowUp, ArrowUpDown, Copy, Lock, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { computeTotals, ComputedTotals, displayDate, DocCharge, DocLine, LineKind, Override } from '@pow/core';
import { Button, Field, Modal, NumberInput } from '@/components/ui';
import { inr } from '@/components/review/model';

export type EditLine = DocLine & { id: string; amountOverride?: Override };
export interface EditableContent {
  lines: EditLine[];
  charges: DocCharge[];
  supplyType?: 'INTRA' | 'INTER';
  overrides?: Record<string, Override>;
  amountInWords?: string | null;
  roundToRupee?: boolean;
}

export function totalsOf(c: EditableContent): ComputedTotals {
  const overrides: Record<string, Override> = {};
  for (const [k, v] of Object.entries(c.overrides ?? {})) if (v && !k.startsWith('lines.')) overrides[k] = v;
  (c.lines ?? []).forEach((l, i) => l.amountOverride && (overrides[`lines.${i}.amount`] = l.amountOverride));
  return computeTotals({ lines: c.lines ?? [], charges: c.charges ?? [], supplyType: c.supplyType, overrides, amountInWords: c.amountInWords, roundToRupee: c.roundToRupee });
}

let seq = 0;
const newId = () => `n${Date.now().toString(36)}${(seq++).toString(36)}`;

const KIND_LABEL: Record<LineKind, string> = {
  ITEM: 'Item',
  MACHINE_HIRE: 'Machine hire',
  OPERATOR_BATTA: 'Operator batta',
  TRANSPORT: 'Transport',
  LABOUR: 'Labour',
  LUMP_SUM: 'Lump sum',
  CHARGE: 'Charge',
};
const UNITS = ['NOS', 'MTR', 'KG', 'LTR', 'DAY', 'HR', 'CFT', 'SQFT', 'BAG', 'SET', 'LS', 'TRIP'];

/**
 * Lines, charges, GST and totals of a PO/WO/quotation. Every value is editable; computed values can be overridden
 * with a reason (lock icon). Lines collapse to cards on phones.
 */
export function DocEditor<T extends EditableContent>({
  value,
  onChange,
  editable,
  workOrder,
  userName,
  onRemoved,
  lineDates,
}: {
  value: T;
  onChange: (fn: (c: T) => T) => void;
  editable: boolean;
  workOrder?: boolean;
  userName?: string;
  onRemoved?: (label: string, undo: () => void) => void;
  /** bill date of each line, by the bill number it came from ('' = lines with no bill number) */
  lineDates?: Record<string, string>;
}) {
  const t = totalsOf(value);
  const dateOf = (l: EditLine) => (lineDates ? lineDates[l.billRef ?? ''] ?? lineDates[''] ?? null : null);
  const distinctDates = new Set(value.lines.map(dateOf).filter(Boolean)).size;
  /** Sort the lines by their bill date; lines with no date go last; same-date lines keep their order. */
  const sortByDate = (dir: 'asc' | 'desc') => {
    const before = value;
    onChange((c) => {
      const keyed = c.lines.map((l, i) => ({ l, i, d: dateOf(l) }));
      keyed.sort((a, b) => (a.d && b.d ? (a.d < b.d ? -1 : a.d > b.d ? 1 : 0) * (dir === 'asc' ? 1 : -1) : a.d ? -1 : b.d ? 1 : 0) || a.i - b.i);
      return { ...c, lines: keyed.map((k) => k.l) };
    });
    onRemoved?.(dir === 'asc' ? 'Items sorted by date, oldest first' : 'Items sorted by date, newest first', () => onChange(() => before));
  };
  const [open, setOpen] = useState<string | null>(null);
  // "Reorder": arrows on every line, so the print order (indent, PO, estimate, workbook) can be set quickly
  const [reorder, setReorder] = useState(false);
  const [override, setOverride] = useState<{ key: string; label: string; computed: number; lineId?: string } | null>(null);

  const setLine = (id: string, patch: Partial<EditLine>) => onChange((c) => ({ ...c, lines: c.lines.map((l) => (l.id === id ? { ...l, ...patch } : l)) }));
  const addLine = (kind?: LineKind) => {
    const id = newId();
    const last = value.lines[value.lines.length - 1];
    const preset: Partial<EditLine> =
      kind === 'MACHINE_HIRE' ? { unit: 'DAY', description: 'Machine hire' } : kind === 'OPERATOR_BATTA' ? { unit: 'DAY', description: 'Operator batta' } : kind === 'TRANSPORT' ? { description: 'Transport', qty: null, rate: null } : kind === 'LUMP_SUM' ? { description: '', qty: null, rate: null } : {};
    onChange((c) => ({ ...c, lines: [...c.lines, { id, description: '', unit: last?.unit ?? null, gstRate: last?.gstRate ?? 18, qty: null, rate: null, amount: null, kind, ...preset }] }));
    setOpen(id);
  };
  const remove = (id: string) => {
    const before = value;
    onChange((c) => ({ ...c, lines: c.lines.filter((l) => l.id !== id) }));
    onRemoved?.('Line deleted', () => onChange(() => before));
  };
  const move = (id: string, d: -1 | 1) =>
    onChange((c) => {
      const i = c.lines.findIndex((l) => l.id === id);
      const j = i + d;
      if (j < 0 || j >= c.lines.length) return c;
      const lines = [...c.lines];
      [lines[i], lines[j]] = [lines[j], lines[i]];
      return { ...c, lines };
    });
  const dup = (id: string) =>
    onChange((c) => {
      const i = c.lines.findIndex((l) => l.id === id);
      return { ...c, lines: [...c.lines.slice(0, i + 1), { ...c.lines[i], id: newId(), amountOverride: undefined }, ...c.lines.slice(i + 1)] };
    });

  return (
    <div className="space-y-5">
      <section className="card p-4" aria-labelledby="items-h">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 id="items-h" className="h-section">
            {workOrder ? 'Work items' : 'Items'} <span className="font-normal text-ink-muted">({value.lines.length})</span>
          </h2>
          {editable && (
            <div className="flex flex-wrap gap-2">
              {value.lines.length > 1 && lineDates && (
                <select
                  className="input min-h-[40px] w-auto py-1 text-sm"
                  aria-label="Sort items by date"
                  value=""
                  disabled={distinctDates < 2}
                  title={distinctDates < 2 ? 'All items are from one bill date' : undefined}
                  onChange={(e) => e.target.value && sortByDate(e.target.value as 'asc' | 'desc')}
                >
                  <option value="">{distinctDates < 2 ? 'Sort by date (one date only)' : 'Sort by date…'}</option>
                  <option value="asc">Date, oldest first</option>
                  <option value="desc">Date, newest first</option>
                </select>
              )}
              {value.lines.length > 1 && (
                <Button variant={reorder ? 'primary' : 'ghost'} className="min-h-[40px] text-sm" aria-pressed={reorder} onClick={() => (setReorder((r) => !r), setOpen(null))}>
                  <ArrowUpDown className="h-4 w-4" /> {reorder ? 'Done' : 'Reorder'}
                </Button>
              )}
              {!reorder && workOrder && (
                <>
                  <Button variant="ghost" className="min-h-[40px] text-sm" onClick={() => addLine('MACHINE_HIRE')}>
                    <Plus className="h-4 w-4" /> Machine hire
                  </Button>
                  <Button variant="ghost" className="min-h-[40px] text-sm" onClick={() => addLine('OPERATOR_BATTA')}>
                    <Plus className="h-4 w-4" /> Batta
                  </Button>
                  <Button variant="ghost" className="min-h-[40px] text-sm" onClick={() => addLine('LUMP_SUM')}>
                    <Plus className="h-4 w-4" /> Lump sum
                  </Button>
                </>
              )}
              {!reorder && (
                <Button variant="secondary" className="min-h-[40px]" onClick={() => addLine(workOrder ? 'LABOUR' : 'ITEM')}>
                  <Plus className="h-4 w-4" /> Add line
                </Button>
              )}
            </div>
          )}
        </div>
        {reorder && <p className="help mb-2">Move the lines with the arrows. The indent, order, estimate and workbook print them in this order.</p>}
        {!value.lines.length && <p className="rounded-lg bg-navy-50/60 p-4 text-sm text-ink-muted">No lines yet. Tap “Add line”.</p>}
        <ul className="space-y-2">
          {value.lines.map((l, i) => {
            const lump = l.qty == null || l.rate == null;
            const isOpen = open === l.id;
            return (
              <li key={l.id} className={clsx('rounded-xl border border-line', isOpen && 'ring-1 ring-navy-200')}>
                <div className="flex items-stretch">
                <button className="flex min-h-[56px] min-w-0 flex-1 items-start gap-3 px-3 py-2 text-left" onClick={() => !reorder && setOpen(isOpen ? null : l.id)} aria-expanded={isOpen}>
                  <span className="mt-0.5 w-6 shrink-0 text-xs tabular-nums text-ink-faint">{i + 1}</span>
                  <span className="min-w-0 flex-1">
                    <span className={clsx('block truncate text-sm font-medium', !l.description && 'text-ink-faint')}>{l.description || 'New line — tap to fill in'}</span>
                    <span className="block text-xs text-ink-muted">
                      {lump ? 'Lump sum' : `${l.qty} ${l.unit ?? ''} × ${inr(l.rate)}`}
                      {l.discountPct ? ` − ${l.discountPct}%` : ''}
                      {l.gstRate != null ? ` · GST ${l.gstRate}%` : ''}
                      {l.kind && l.kind !== 'ITEM' ? ` · ${KIND_LABEL[l.kind]}` : ''}
                      {l.period ? ` · ${l.period}` : ''}
                      {distinctDates > 1 && dateOf(l) ? ` · ${l.billRef ? `Bill ${l.billRef}, ` : ''}${displayDate(dateOf(l))}` : ''}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1 text-sm font-semibold tabular-nums">
                    {l.amountOverride && <Lock className="h-3.5 w-3.5 text-navy-700" aria-label="Amount typed by hand" />}
                    {inr(t.lineAmounts[i])}
                  </span>
                </button>
                {reorder && (
                  <span className="flex shrink-0 items-center gap-0.5 border-l border-line px-1">
                    <button aria-label={`Move line ${i + 1} up`} className="rounded-lg p-2.5 text-navy-700 hover:bg-navy-50 disabled:opacity-30" disabled={i === 0} onClick={() => move(l.id, -1)}>
                      <ArrowUp className="h-4 w-4" />
                    </button>
                    <button aria-label={`Move line ${i + 1} down`} className="rounded-lg p-2.5 text-navy-700 hover:bg-navy-50 disabled:opacity-30" disabled={i === value.lines.length - 1} onClick={() => move(l.id, 1)}>
                      <ArrowDown className="h-4 w-4" />
                    </button>
                  </span>
                )}
                </div>
                {isOpen && !reorder && (
                  <div className="space-y-3 border-t border-line px-3 py-3">
                    <Field label="Description">
                      <textarea className="input min-h-[44px]" rows={2} value={l.description} readOnly={!editable} onChange={(e) => setLine(l.id, { description: e.target.value })} autoFocus={!l.description} />
                    </Field>
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                      <Field label="Qty">
                        <NumberInput decimals={3} value={l.qty} disabled={!editable} onChange={(v) => setLine(l.id, { qty: v })} />
                      </Field>
                      <Field label="Unit">
                        <input className="input uppercase" list="doc-units" value={l.unit ?? ''} readOnly={!editable} onChange={(e) => setLine(l.id, { unit: e.target.value.toUpperCase() || null })} />
                      </Field>
                      <Field label="Rate ₹">
                        <NumberInput value={l.rate} disabled={!editable} onChange={(v) => setLine(l.id, { rate: v })} />
                      </Field>
                      <Field label="Discount %">
                        <NumberInput value={l.discountPct} disabled={!editable} onChange={(v) => setLine(l.id, { discountPct: v })} />
                      </Field>
                      <Field label="GST %">
                        <select className="input" value={l.gstRate ?? ''} disabled={!editable} onChange={(e) => setLine(l.id, { gstRate: e.target.value === '' ? null : Number(e.target.value) })}>
                          <option value="">—</option>
                          {[0, 5, 12, 18, 28].map((r) => (
                            <option key={r} value={r}>
                              {r}%
                            </option>
                          ))}
                        </select>
                      </Field>
                      <Field label="HSN / SAC">
                        <input className="input" inputMode="numeric" value={l.hsn ?? ''} readOnly={!editable} onChange={(e) => setLine(l.id, { hsn: e.target.value.replace(/\D/g, '') || null })} />
                      </Field>
                      <Field label={lump ? 'Amount ₹' : 'Amount ₹ (if lump sum)'} className="col-span-2">
                        <NumberInput value={l.amount} disabled={!editable} onChange={(v) => setLine(l.id, { amount: v })} />
                      </Field>
                      {workOrder && (
                        <Field label="Period" className="col-span-2" help="e.g. 01-04-2026 to 15-06-2026">
                          <input className="input" value={l.period ?? ''} readOnly={!editable} onChange={(e) => setLine(l.id, { period: e.target.value || null })} />
                        </Field>
                      )}
                      <Field label="Indent no." className={workOrder ? 'col-span-2' : 'col-span-2'}>
                        <input className="input" value={l.indentNo ?? ''} readOnly={!editable} onChange={(e) => setLine(l.id, { indentNo: e.target.value || null })} />
                      </Field>
                      <Field label="Type" className="col-span-2">
                        <select className="input" value={l.kind ?? 'ITEM'} disabled={!editable} onChange={(e) => setLine(l.id, { kind: e.target.value as LineKind })}>
                          {Object.entries(KIND_LABEL).map(([k, v]) => (
                            <option key={k} value={k}>
                              {v}
                            </option>
                          ))}
                        </select>
                      </Field>
                    </div>
                    {!lump && <p className="help -mt-1">Amount is qty × rate{l.discountPct ? ' less discount' : ''} = {inr(t.lineAmounts[i])}. Leave qty or rate blank for a lump-sum line.</p>}
                    {editable && (
                      <div className="flex flex-wrap gap-1 pt-1">
                        <Button variant="ghost" className="min-h-[40px] whitespace-nowrap text-sm" onClick={() => setOverride({ key: `line:${l.id}`, label: `amount of line ${i + 1}`, computed: t.lineAmounts[i], lineId: l.id })}>
                          <Lock className="h-4 w-4" /> {l.amountOverride ? 'Change the amount' : 'Type the amount'}
                        </Button>
                        <Button variant="ghost" className="min-h-[40px] text-sm" onClick={() => dup(l.id)}>
                          <Copy className="h-4 w-4" /> Duplicate
                        </Button>
                        <Button variant="ghost" className="min-h-[40px]" disabled={i === 0} onClick={() => move(l.id, -1)} aria-label="Move up">
                          <ArrowUp className="h-4 w-4" />
                        </Button>
                        <Button variant="ghost" className="min-h-[40px]" disabled={i === value.lines.length - 1} onClick={() => move(l.id, 1)} aria-label="Move down">
                          <ArrowDown className="h-4 w-4" />
                        </Button>
                        <Button variant="danger" className="ml-auto min-h-[40px] whitespace-nowrap text-sm" onClick={() => remove(l.id)}>
                          <Trash2 className="h-4 w-4" /> Delete
                        </Button>
                      </div>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        <datalist id="doc-units">
          {UNITS.map((u) => (
            <option key={u} value={u} />
          ))}
        </datalist>
      </section>

      <section className="card p-4" aria-labelledby="charges-h">
        <div className="mb-2 flex items-center justify-between">
          <h2 id="charges-h" className="h-section">
            Other charges
          </h2>
          {editable && (
            <Button variant="ghost" className="min-h-[40px]" onClick={() => onChange((c) => ({ ...c, charges: [...c.charges, { label: 'Transport', amount: 0, taxable: true, gstRate: null }] }))}>
              <Plus className="h-4 w-4" /> Add charge
            </Button>
          )}
        </div>
        {!value.charges.length && <p className="help">Transport, loading or labour charged separately. None yet.</p>}
        {value.charges.map((c, i) => (
          <div key={i} className="mb-2 grid grid-cols-[1fr_120px_auto_auto] items-center gap-2">
            <input aria-label="Charge name" className="input" value={c.label} readOnly={!editable} onChange={(e) => onChange((v) => ({ ...v, charges: v.charges.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) }))} />
            <NumberInput aria-label="Charge amount" value={c.amount} disabled={!editable} onChange={(n) => onChange((v) => ({ ...v, charges: v.charges.map((x, j) => (j === i ? { ...x, amount: n ?? 0 } : x)) }))} />
            <label className="flex min-h-[44px] items-center gap-1.5 text-xs">
              <input type="checkbox" className="h-4 w-4" checked={c.taxable} disabled={!editable} onChange={(e) => onChange((v) => ({ ...v, charges: v.charges.map((x, j) => (j === i ? { ...x, taxable: e.target.checked } : x)) }))} />
              GST
            </label>
            {editable && (
              <button aria-label="Delete charge" className="rounded-lg p-2.5 text-ink-muted hover:text-danger" onClick={() => onChange((v) => ({ ...v, charges: v.charges.filter((_, j) => j !== i) }))}>
                <Trash2 className="h-4 w-4" />
              </button>
            )}
          </div>
        ))}
      </section>

      <section className="card p-4" aria-labelledby="tax-h">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 id="tax-h" className="h-section">
            GST and totals
          </h2>
          <div role="radiogroup" aria-label="Shop in the same state or another state" className="flex rounded-lg bg-navy-50/70 p-1 text-sm">
            {(['INTRA', 'INTER'] as const).map((s) => (
              <button
                key={s}
                role="radio"
                aria-checked={t.supplyType === s}
                disabled={!editable}
                onClick={() => onChange((c) => ({ ...c, supplyType: s }))}
                className={clsx('min-h-[36px] rounded-md px-3', t.supplyType === s ? 'bg-white font-semibold text-navy-800 shadow-card' : 'text-ink-muted')}
              >
                {s === 'INTRA' ? 'Same state (CGST + SGST)' : 'Other state (IGST)'}
              </button>
            ))}
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="table-base min-w-[400px]">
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
                    return (
                      <td key={f} className="text-right tabular-nums">
                        <button disabled={!editable} className="inline-flex items-center gap-1 rounded px-1 hover:bg-navy-50 disabled:hover:bg-transparent" onClick={() => setOverride({ key: k, label: `${f.toUpperCase()} at ${r.rate}%`, computed: (r as any)[f] })}>
                          {t.overridden.includes(k) && <Lock className="h-3 w-3 text-navy-700" aria-label="Typed by hand" />}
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
          <Row label="Round off" value={inr(t.roundOff)} locked={t.overridden.includes('roundOff')} onClick={editable ? () => setOverride({ key: 'roundOff', label: 'round off', computed: t.roundOff }) : undefined} />
          <Row label="Grand total" value={inr(t.grandTotal)} strong locked={t.overridden.includes('grandTotal')} onClick={editable ? () => setOverride({ key: 'grandTotal', label: 'grand total', computed: t.grandTotal }) : undefined} />
        </dl>
        <Field label="Amount in words" className="mt-3" help="Filled in from the total. You can change it.">
          <textarea className="input min-h-[64px]" value={value.amountInWords ?? t.amountInWords} readOnly={!editable} onChange={(e) => onChange((c) => ({ ...c, amountInWords: e.target.value }))} />
        </Field>
        {value.amountInWords && editable && (
          <button className="btn-ghost -ml-2 mt-1 text-sm" onClick={() => onChange((c) => ({ ...c, amountInWords: null }))}>
            <RotateCcw className="h-4 w-4" /> Use generated words
          </button>
        )}
      </section>

      <OverrideModal
        target={override}
        current={override ? (override.lineId ? value.lines.find((l) => l.id === override.lineId)?.amountOverride : value.overrides?.[override.key]) : undefined}
        user={userName}
        onClose={() => setOverride(null)}
        onSave={(o) => {
          if (!override) return;
          if (override.lineId) setLine(override.lineId, { amountOverride: o ?? undefined });
          else
            onChange((c) => {
              const next = { ...(c.overrides ?? {}) };
              if (o) next[override.key] = o;
              else delete next[override.key];
              return { ...c, overrides: next };
            });
          setOverride(null);
        }}
      />
    </div>
  );
}

function Row({ label, value, strong, locked, onClick }: { label: string; value: string; strong?: boolean; locked?: boolean; onClick?: () => void }) {
  return (
    <div className={clsx('flex items-center justify-between gap-3', strong && 'border-t border-line pt-2 text-base font-semibold')}>
      <dt className="text-ink-soft">{label}</dt>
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
      title={`Change ${target.label} by hand`}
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
      <p className="mb-3 text-sm text-ink-muted">Calculated value: {inr(target.computed)}. An overridden value shows a lock on the screen and on the PDF.</p>
      <Field label="Value ₹">
        <NumberInput value={value} onChange={setValue} autoFocus />
      </Field>
      <Field label="Reason" help="Why? e.g. “as printed on the bill”." className="mt-3">
        <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
    </Modal>
  );
}
