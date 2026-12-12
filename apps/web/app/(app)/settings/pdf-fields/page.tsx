'use client';
import clsx from 'clsx';
import { Lock } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import useSWR from 'swr';
import type { PdfDoc, PdfDocDef, PdfFields } from '@pow/core';
import { api, fetcher } from '@/lib/api';
import { useSession } from '@/lib/session';
import { useToast } from '@/components/toast';
import { EmptyState, PageHeader, Skeleton } from '@/components/ui';

interface Resp {
  docs: PdfDocDef[];
  fields: PdfFields;
}

/** Print order of each table; names starting with # are columns that always print. */
const TABLE: Record<PdfDoc, string[]> = {
  quotation: ['serial', 'itemCode', '#Description', 'indentNo', 'hsn', 'unit', 'qty', 'rate', 'discount', 'gstRate', '#Amount'],
  indent: ['#Item description', '#Qty to purchase'],
  order: ['serial', 'itemCode', '#Item description', 'unit', 'qty', 'rate', '#Amount'],
  bill: ['serial', '#Description', 'hsn', 'unit', 'qty', 'rate', 'discount', 'gstRate', '#Amount'],
  workbook: ['date', '#Item', 'hsn', 'qty', 'rate', 'gstRate', 'taxable', 'gstAmount', '#Total'],
  stock: ['#Item', 'unit', 'opening', 'received', 'issued', '#Balance', 'lastRate', 'value'],
};
const WIDE = new Set(['#Description', '#Item description', '#Item']);

/** Settings › PDF fields: which columns and parts each PDF prints. */
export default function PdfFieldsPage() {
  const { can } = useSession();
  const toast = useToast();
  const { data, mutate } = useSWR<Resp>('/settings/pdf-fields', fetcher);
  const [doc, setDoc] = useState<PdfDoc>('quotation');
  const [form, setForm] = useState<PdfFields | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (data && !form) setForm(structuredClone(data.fields));
  }, [data, form]);

  const editable = can('manageTemplates');
  const changed = !!data && !!form && JSON.stringify(form) !== JSON.stringify(data.fields);
  const def = data?.docs.find((d) => d.key === doc);

  if (!data || !form || !def) return <Skeleton className="h-96" />;

  const flip = (k: string) => editable && setForm({ ...form, [doc]: { ...form[doc], [k]: !form[doc][k] } });
  const reset = () => setForm({ ...form, [doc]: Object.fromEntries(def.fields.map((f) => [f.key, f.def])) });
  async function save() {
    setSaving(true);
    try {
      const r = await api<Resp>('/settings/pdf-fields', { method: 'PUT', json: { fields: form } });
      await mutate(r, { revalidate: false });
      setForm(structuredClone(r.fields));
      toast.ok('PDF fields saved');
    } catch (e) {
      toast.error(e);
    } finally {
      setSaving(false);
    }
  }

  const shown = (d: PdfDocDef) => d.fields.filter((f) => form[d.key][f.key]).length;
  const isDefault = def.fields.every((f) => form[doc][f.key] === f.def);

  return (
    <div className={clsx('animate-fadeUp', changed && 'pb-24')}>
      <PageHeader
        title="PDF fields"
        subtitle="Choose what each PDF prints. Applies to every PDF made after you save; PDFs already downloaded stay as they are."
        back={
          <Link href="/settings" className="mb-1 inline-block text-sm text-navy-700 hover:underline">
            ‹ Settings
          </Link>
        }
      />

      {!editable && <p className="mb-4 rounded-lg bg-navy-50 px-4 py-3 text-sm text-navy-800">Only an admin can change these. You can see what each PDF prints.</p>}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_300px] lg:items-start">
        {/* which PDF */}
        <nav aria-label="PDFs" className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 lg:col-span-2">
          {data.docs.map((d) => {
            const active = d.key === doc;
            const dirty = JSON.stringify(form[d.key]) !== JSON.stringify(data.fields[d.key]);
            return (
              <button
                key={d.key}
                onClick={() => setDoc(d.key)}
                aria-current={active ? 'page' : undefined}
                className={clsx(
                  'flex min-h-[52px] shrink-0 items-center gap-3 rounded-lg border px-3 text-left transition-colors',
                  active ? 'border-navy-800 bg-navy-800 text-white' : 'border-line bg-white text-ink hover:bg-navy-50',
                )}
              >
                <span className="min-w-0 flex-1">
                  <span className="block whitespace-nowrap text-sm font-medium">{d.title}</span>
                  <span className={clsx('block text-xs tabular-nums', active ? 'text-navy-200' : 'text-ink-muted')}>
                    {shown(d)} of {d.fields.length} shown
                  </span>
                </span>
                {dirty && <span className={clsx('h-2 w-2 shrink-0 rounded-full', active ? 'bg-attention-ring' : 'bg-attention')} aria-label="Not saved yet" />}
              </button>
            );
          })}
        </nav>

        {/* the choices */}
        <section className="card p-4 sm:p-5" aria-labelledby="doc-h">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 id="doc-h" className="h-section">
                {def.title}
              </h2>
              <p className="mt-0.5 text-sm text-ink-muted">{def.about}</p>
            </div>
            {editable && !isDefault && (
              <button className="min-h-[40px] rounded-md px-2 text-sm text-navy-700 hover:underline" onClick={reset}>
                Back to the usual set
              </button>
            )}
          </div>

          <p className="mt-4 flex items-center gap-2 text-sm text-ink-soft">
            <Lock className="h-3.5 w-3.5 text-ink-faint" aria-hidden />
            Always printed: {def.fixed.join(' and ')}
          </p>

          {(['column', 'part'] as const).map((kind) => (
            <fieldset key={kind} className="mt-5">
              <legend className="text-sm font-semibold text-ink">{kind === 'column' ? 'Columns of the item table' : 'Other parts of the page'}</legend>
              <ul className="mt-2 divide-y divide-line rounded-lg border border-line">
                {def.fields
                  .filter((f) => f.kind === kind)
                  .map((f) => {
                    const on = form[doc][f.key];
                    return (
                      <li key={f.key}>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={on}
                          disabled={!editable}
                          onClick={() => flip(f.key)}
                          className="flex min-h-[52px] w-full items-center gap-3 px-3 py-2 text-left hover:bg-navy-50/50 disabled:cursor-default disabled:hover:bg-transparent"
                        >
                          <span className="min-w-0 flex-1">
                            <span className={clsx('block text-sm', on ? 'font-medium text-ink' : 'text-ink-muted')}>{f.label}</span>
                            {f.help && <span className="block text-xs text-ink-muted">{f.help}</span>}
                          </span>
                          <span className={clsx('relative h-6 w-10 shrink-0 rounded-full transition-colors', on ? 'bg-navy-700' : 'bg-navy-100')} aria-hidden>
                            <span className={clsx('absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-[left]', on ? 'left-[18px]' : 'left-0.5')} />
                          </span>
                        </button>
                      </li>
                    );
                  })}
              </ul>
            </fieldset>
          ))}
        </section>

        {/* a sketch of the page */}
        <aside className="lg:sticky lg:top-4" aria-label={`How the ${def.title} PDF will look`}>
          <Sheet def={def} on={form[doc]} />
          <p className="mt-2 text-center text-xs text-ink-muted">A sketch of the page, not the real PDF.</p>
        </aside>
      </div>

      {changed && editable && (
        <div className="fixed inset-x-0 bottom-[64px] z-20 border-t border-line bg-white/95 backdrop-blur md:bottom-0 md:left-60">
          <div className="mx-auto flex max-w-5xl items-center gap-3 px-4 py-3">
            <span className="flex-1 text-sm text-ink-soft">Changes not saved yet</span>
            <button className="btn-ghost min-h-[44px]" onClick={() => setForm(structuredClone(data.fields))} disabled={saving}>
              Undo changes
            </button>
            <button className="btn-primary min-h-[44px]" onClick={save} disabled={saving}>
              {saving ? 'Saving…' : 'Save PDF fields'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** A small A4 sheet: letterhead, the item table with the chosen columns, then the chosen parts. */
function Sheet({ def, on }: { def: PdfDocDef; on: Record<string, boolean> }) {
  const label = useMemo(() => Object.fromEntries(def.fields.map((f) => [f.key, f.label])), [def]);
  const cols = TABLE[def.key].filter((k) => k.startsWith('#') || on[k]);
  const parts = def.fields.filter((f) => f.kind === 'part' && on[f.key]);
  const name = (k: string) => (k.startsWith('#') ? k.slice(1) : label[k]);
  return (
    <div className="mx-auto aspect-[210/297] w-full max-w-[320px] overflow-hidden rounded-sm bg-white p-[7%] shadow-lift ring-1 ring-line">
      <div className="flex items-center gap-2 border-b border-navy-100 pb-2">
        <span className="h-6 w-6 rounded-full bg-navy-100" />
        <span className="flex-1 space-y-1">
          <span className="block h-1.5 w-2/3 rounded bg-navy-700" />
          <span className="block h-1 w-1/2 rounded bg-navy-100" />
        </span>
      </div>
      <p className="mt-2 text-center text-[9px] font-semibold tracking-wide text-navy-800">{def.title}</p>
      <table className="mt-2 w-full table-fixed border-collapse text-[6.5px] leading-tight">
        <colgroup>
          {cols.map((k) => (
            <col key={k} style={{ width: `${(WIDE.has(k) ? 3 : 1) * (100 / cols.reduce((a, c) => a + (WIDE.has(c) ? 3 : 1), 0))}%` }} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {cols.map((k) => (
              <th key={k} className={clsx('truncate border border-navy-800 px-0.5 py-1 font-medium text-white', k.startsWith('#') ? 'bg-navy-900' : 'bg-navy-700')} title={name(k)}>
                {name(k)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {[0.8, 0.55, 0.7, 0.45].map((w, r) => (
            <tr key={r}>
              {cols.map((k) => (
                <td key={k} className="border border-line px-0.5 py-1">
                  <span className="block h-1 rounded bg-navy-100" style={{ width: `${WIDE.has(k) ? w * 100 : 70}%` }} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-1 ml-auto w-2/5 space-y-1">
        <span className="block h-1 rounded bg-navy-100" />
        <span className="block h-1.5 rounded bg-navy-700" />
      </div>
      <ul className="mt-3 space-y-1.5">
        {parts.map((p) => (
          <li key={p.key} className="rounded-sm border border-dashed border-navy-200 px-1.5 py-1 text-[7px] text-navy-700">
            {p.label}
          </li>
        ))}
      </ul>
    </div>
  );
}
