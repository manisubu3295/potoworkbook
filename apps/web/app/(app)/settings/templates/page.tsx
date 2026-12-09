'use client';
import clsx from 'clsx';
import { ChevronLeft, ImagePlus, Plus, Star, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import useSWR from 'swr';
import { api, fetcher, upload } from '@/lib/api';
import { useSession } from '@/lib/session';
import { useToast } from '@/components/toast';
import { Button, EmptyState, Field, Modal, PageHeader, SearchSelect, Skeleton } from '@/components/ui';

type Cfg = Record<string, any> & { columns: Record<string, boolean>; theme: { primary: string; accent: string; muted: string }; terms: string[] };
interface Tpl {
  id: string;
  entityId: string;
  name: string;
  isDefault: boolean;
  active: boolean;
  entity: { name: string; shortCode: string };
  latest: { id: string; version: number; createdAt: string; config: Cfg } | null;
}

const COLUMNS: [string, string][] = [
  ['serial', 'S.No.'],
  ['itemCode', 'Item code'],
  ['description', 'Description'],
  ['indentNo', 'Indent no.'],
  ['hsn', 'HSN / SAC'],
  ['unit', 'Unit'],
  ['qty', 'Quantity'],
  ['rate', 'Unit price'],
  ['discount', 'Discount %'],
  ['gstRate', 'GST %'],
  ['amount', 'Amount'],
];
const TEXT: [string, string, string?][] = [
  ['orgName', 'Organisation name'],
  ['trustLine', 'Trust line', 'e.g. Managed by Mata Amritanandamayi Math'],
  ['locality', 'Locality'],
  ['taluk', 'Taluk'],
  ['district', 'District'],
  ['state', 'State'],
  ['pin', 'PIN'],
  ['phones', 'Phone numbers'],
  ['email', 'Email'],
  ['gstin', 'GSTIN'],
  ['referenceLabel', 'Reference line (default text)', 'Printed as typed; the date is filled per document only if the user enters one'],
  ['signatoryLabel', 'Signatory label'],
  ['signatoryName', 'Signatory name'],
  ['footer', 'Footer'],
];

/** S12: header template designer with live preview. Saving creates a new immutable version. */
export default function TemplatesPage() {
  const { can } = useSession();
  const toast = useToast();
  const { data: entities } = useSWR<{ id: string; name: string; shortCode: string }[]>('/entities', fetcher);
  const [entityId, setEntityId] = useState('');
  useEffect(() => {
    if (entities?.length && !entityId) setEntityId(entities[0].id);
  }, [entities, entityId]);
  const { data: list, mutate } = useSWR<Tpl[]>(entityId ? `/templates?entityId=${entityId}` : null, fetcher);
  const [selId, setSelId] = useState('');
  const sel = list?.find((t) => t.id === selId) ?? list?.find((t) => t.isDefault) ?? list?.[0];
  const [cfg, setCfg] = useState<Cfg | null>(null);
  const [dirty, setDirty] = useState(false);
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    setCfg(sel?.latest?.config ?? null);
    setDirty(false);
  }, [sel?.id, sel?.latest?.id]);
  const set = (patch: Partial<Cfg>) => (setCfg((c) => (c ? { ...c, ...patch } : c)), setDirty(true));

  // live preview (debounced)
  const [html, setHtml] = useState('');
  const [type, setType] = useState<'PO' | 'WO'>('PO');
  useEffect(() => {
    if (!cfg || !entityId) return;
    const h = setTimeout(async () => {
      try {
        const r = await fetch('/api/templates/preview', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ config: cfg, entityId, type }) });
        setHtml(await r.text());
      } catch {
        /* keep the last preview */
      }
    }, 500);
    return () => clearTimeout(h);
  }, [cfg, entityId, type]);

  if (!can('manageTemplates')) return <EmptyState title="Templates are managed by Admins" body="Ask an Admin to change the PO / WO header." />;
  if (!entities || (entityId && !list)) return <Skeleton className="h-96" />;

  const save = async () => {
    if (!sel || !cfg) return;
    try {
      const r = await api<{ version: number }>(`/templates/${sel.id}/versions`, { method: 'POST', json: { config: cfg } });
      toast.ok(`Saved as version ${r.version}. New documents use it; existing documents keep their version.`);
      setDirty(false);
      mutate();
    } catch (e) {
      toast.error(e);
    }
  };

  return (
    <div className="space-y-4 pb-24">
      <Link href="/settings" className="inline-flex min-h-[36px] items-center gap-1 text-sm text-ink-muted hover:text-navy-800">
        <ChevronLeft className="h-4 w-4" /> Settings
      </Link>
      <PageHeader title="Header templates" subtitle="The letterhead and layout of PO, WO and quotation PDFs. Each save is a new version; documents keep the version they were made with." />
      <div className="flex flex-wrap items-end gap-2">
        {entities.length > 1 && (
          <Field label="Organisation" className="min-w-[220px]">
            <SearchSelect ariaLabel="Organisation" value={entityId} onChange={(v) => (setEntityId(v), setSelId(''))} options={entities.map((e) => ({ value: e.id, label: e.name, hint: e.shortCode }))} />
          </Field>
        )}
        <Field label="Template" className="min-w-[220px]">
          <select className="input" value={sel?.id ?? ''} onChange={(e) => setSelId(e.target.value)} aria-label="Template">
            {(list ?? []).map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
                {t.isDefault ? ' (default)' : ''}
                {!t.active ? ' (hidden)' : ''} · v{t.latest?.version}
              </option>
            ))}
          </select>
        </Field>
        <Button variant="secondary" onClick={() => setCreating(true)}>
          <Plus className="h-4 w-4" /> New template
        </Button>
        {sel && !sel.isDefault && (
          <Button
            variant="ghost"
            onClick={async () => {
              await api(`/templates/${sel.id}`, { method: 'PUT', json: { isDefault: true } }).catch((e) => toast.error(e));
              mutate();
            }}
          >
            <Star className="h-4 w-4" /> Make default
          </Button>
        )}
      </div>

      {!sel || !cfg ? (
        <EmptyState title="No template yet" body="Create the first template for this organisation." action={<Button onClick={() => setCreating(true)}>New template</Button>} />
      ) : (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,420px)_1fr]">
          <div className="space-y-4">
            <section className="card space-y-3 p-4">
              <h2 className="h-section">Letterhead</h2>
              <Logo cfg={cfg} onChange={(logoKey) => set({ logoKey })} />
              {TEXT.slice(0, 10).map(([k, l, h]) => (
                <Field key={k} label={l} help={h}>
                  <input className="input" value={cfg[k] ?? ''} onChange={(e) => set({ [k]: e.target.value })} />
                </Field>
              ))}
            </section>
            <section className="card space-y-3 p-4">
              <h2 className="h-section">Item table columns</h2>
              <div className="grid grid-cols-2 gap-2">
                {COLUMNS.map(([k, l]) => (
                  <label key={k} className="flex min-h-[40px] items-center gap-2 text-sm">
                    <input type="checkbox" className="h-4 w-4" checked={!!cfg.columns[k]} disabled={k === 'description' || k === 'amount'} onChange={(e) => set({ columns: { ...cfg.columns, [k]: e.target.checked } })} />
                    {l}
                  </label>
                ))}
              </div>
              <label className="flex min-h-[40px] items-center gap-2 text-sm">
                <input type="checkbox" className="h-4 w-4" checked={cfg.showAmountInWords} onChange={(e) => set({ showAmountInWords: e.target.checked })} /> Amount in words
              </label>
              <label className="flex min-h-[40px] items-center gap-2 text-sm">
                <input type="checkbox" className="h-4 w-4" checked={cfg.showIndentReference} onChange={(e) => set({ showIndentReference: e.target.checked })} /> Indent reference
              </label>
              <label className="flex min-h-[40px] items-center gap-2 text-sm">
                <input type="checkbox" className="h-4 w-4" checked={cfg.pageNumbers} onChange={(e) => set({ pageNumbers: e.target.checked })} /> Page numbers
              </label>
            </section>
            <section className="card space-y-3 p-4">
              <h2 className="h-section">Text and signatory</h2>
              {TEXT.slice(10).map(([k, l, h]) => (
                <Field key={k} label={l} help={h}>
                  <input className="input" value={cfg[k] ?? ''} onChange={(e) => set({ [k]: e.target.value })} />
                </Field>
              ))}
              <div className="flex items-center justify-between">
                <span className="label">Default terms</span>
                <Button variant="ghost" className="min-h-[36px]" onClick={() => set({ terms: [...cfg.terms, ''] })}>
                  <Plus className="h-4 w-4" /> Add
                </Button>
              </div>
              {cfg.terms.map((t, i) => (
                <div key={i} className="flex gap-2">
                  <textarea aria-label={`Term ${i + 1}`} className="input min-h-[44px] flex-1" rows={1} value={t} onChange={(e) => set({ terms: cfg.terms.map((x, j) => (j === i ? e.target.value : x)) })} />
                  <button aria-label={`Delete term ${i + 1}`} className="rounded-lg p-2.5 text-ink-muted hover:text-danger" onClick={() => set({ terms: cfg.terms.filter((_, j) => j !== i) })}>
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </section>
            <section className="card grid grid-cols-2 gap-3 p-4">
              <h2 className="h-section col-span-2">Look</h2>
              {(['primary', 'accent', 'muted'] as const).map((k) => (
                <Field key={k} label={k === 'primary' ? 'Main colour' : k === 'accent' ? 'Accent' : 'Muted text'}>
                  <input type="color" className="h-11 w-full cursor-pointer rounded-lg border border-line" value={cfg.theme[k]} onChange={(e) => set({ theme: { ...cfg.theme, [k]: e.target.value } })} />
                </Field>
              ))}
              <Field label="Font">
                <select className="input" value={cfg.font} onChange={(e) => set({ font: e.target.value })}>
                  <option>Noto Sans</option>
                  <option>Noto Serif</option>
                </select>
              </Field>
              <Field label="Paper">
                <select className="input" value={cfg.paper} onChange={(e) => set({ paper: e.target.value })}>
                  <option>A4</option>
                  <option>Letter</option>
                  <option>Legal</option>
                </select>
              </Field>
              <Field label="Language">
                <select className="input" value={cfg.language} onChange={(e) => set({ language: e.target.value })}>
                  <option value="en">English</option>
                  <option value="ta">Tamil</option>
                  <option value="bilingual">English + Tamil</option>
                </select>
              </Field>
            </section>
          </div>
          <div className="lg:sticky lg:top-20 lg:self-start">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-sm text-ink-muted">Live preview (sample data)</span>
              <div role="radiogroup" aria-label="Preview type" className="flex rounded-lg bg-navy-50/70 p-1 text-sm">
                {(['PO', 'WO'] as const).map((t) => (
                  <button key={t} role="radio" aria-checked={type === t} onClick={() => setType(t)} className={clsx('min-h-[32px] rounded-md px-3', type === t ? 'bg-white font-semibold shadow-card' : 'text-ink-muted')}>
                    {t}
                  </button>
                ))}
              </div>
            </div>
            <div className="card overflow-hidden">
              <iframe title="Template preview" sandbox="" srcDoc={html} className="h-[80vh] w-full bg-white" />
            </div>
          </div>
        </div>
      )}

      {sel && cfg && (
        <div className="fixed inset-x-0 bottom-[64px] z-20 border-t border-line bg-white/95 px-4 py-3 backdrop-blur md:bottom-0 md:left-60">
          <div className="mx-auto flex max-w-6xl items-center gap-2">
            <p className="mr-auto text-sm text-ink-muted">{dirty ? 'Unsaved changes' : `Version ${sel.latest?.version} · saved`}</p>
            {dirty && (
              <Button variant="secondary" onClick={() => (setCfg(sel.latest?.config ?? null), setDirty(false))}>
                Discard
              </Button>
            )}
            <Button disabled={!dirty} onClick={save}>
              Save as version {(sel.latest?.version ?? 0) + 1}
            </Button>
          </div>
        </div>
      )}
      {creating && entityId && (
        <NewTemplate
          entityId={entityId}
          from={cfg}
          onClose={() => setCreating(false)}
          onDone={(id) => {
            setCreating(false);
            mutate();
            setSelId(id);
          }}
        />
      )}
    </div>
  );
}

function Logo({ cfg, onChange }: { cfg: Cfg; onChange: (key: string | null) => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const id = useMemo(() => `logo-${Math.random().toString(36).slice(2)}`, []);
  return (
    <div className="flex items-center gap-3">
      <label htmlFor={id} className={clsx('btn-secondary min-h-[44px] cursor-pointer', busy && 'opacity-60')}>
        <ImagePlus className="h-4 w-4" /> {cfg.logoKey ? 'Change logo' : 'Upload logo'}
      </label>
      <input
        id={id}
        type="file"
        accept="image/png,image/jpeg,image/svg+xml"
        className="hidden"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          setBusy(true);
          try {
            const form = new FormData();
            form.append('file', f);
            const r = await upload<{ logoKey: string }>('/templates/logo', form);
            onChange(r.logoKey);
          } catch (err) {
            toast.error(err);
          } finally {
            setBusy(false);
          }
        }}
      />
      {cfg.logoKey && (
        <button className="btn-ghost text-sm" onClick={() => onChange(null)}>
          Remove
        </button>
      )}
    </div>
  );
}

function NewTemplate({ entityId, from, onClose, onDone }: { entityId: string; from: Cfg | null; onClose: () => void; onDone: (id: string) => void }) {
  const toast = useToast();
  const [name, setName] = useState('');
  return (
    <Modal
      open
      onClose={onClose}
      title="New template"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!name.trim()}
            onClick={async () => {
              try {
                const r = await api<{ id: string }>('/templates', { method: 'POST', json: { entityId, name: name.trim(), config: from ?? undefined } });
                onDone(r.id);
              } catch (e) {
                toast.error(e);
              }
            }}
          >
            Create
          </Button>
        </>
      }
    >
      <Field label="Name" help={from ? 'Starts as a copy of the template you were viewing.' : undefined}>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus placeholder="e.g. Kanyakumari schools" />
      </Field>
    </Modal>
  );
}
