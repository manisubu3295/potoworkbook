'use client';
import { Download, Pencil, Plus, Upload } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useRef, useState } from 'react';
import useSWR from 'swr';
import { api, fetcher } from '@/lib/api';
import { useSession } from '@/lib/session';
import { useToast } from '@/components/toast';
import { Button, EmptyState, Field, Input, ListSkeleton, Modal, NumberInput, PageHeader } from '@/components/ui';

interface District {
  id: string;
  entityId: string;
  name: string;
  nameTa: string | null;
  code: string;
  stateCode: string;
  active: boolean;
  resetPeriod: 'NEVER' | 'YEARLY' | 'MONTHLY';
  padWidth: number;
  headerAddress: string | null;
  headerPhone: string | null;
  headerEmail: string | null;
}

type Summary = Record<string, Record<'PO' | 'WO' | 'EST', { preview: string; highestIssued: number }>>;

export default function DistrictsPage() {
  const { can } = useSession();
  const toast = useToast();
  const isSA = can('manageDistricts');
  const { data, mutate, isLoading } = useSWR<District[]>('/districts?all=1', fetcher);
  const { data: summary, mutate: mutateSummary } = useSWR<Summary>('/districts/numbering-summary', fetcher);
  const { data: entities } = useSWR<{ id: string; shortCode: string; name: string }[]>('/entities', fetcher);
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState<Partial<District> | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const list = useMemo(
    () => (data ?? []).filter((d) => !q || d.name.toLowerCase().includes(q.toLowerCase()) || d.code.toLowerCase() === q.toLowerCase()),
    [data, q],
  );

  const importCsv = async (file: File) => {
    try {
      const csv = await file.text();
      const r = await api<{ created: number; updated: number; errors: string[] }>('/districts/import', { method: 'POST', json: { csv } });
      if (r.errors.length) toast.error({ message: `${r.errors.length} row(s) were skipped`, fix: r.errors.slice(0, 3).join(' · ') });
      toast.ok(`Imported: ${r.created} added, ${r.updated} updated`);
      mutate();
      mutateSummary();
    } catch (e) {
      toast.error(e);
    }
  };

  return (
    <div className="animate-fadeUp">
      <PageHeader
        title="Districts"
        subtitle="District codes are used in PO and WO numbers, e.g. AVKK/26-27/0001."
        back={<Link href="/settings" className="mb-1 inline-block text-sm text-navy-700">← Settings</Link>}
        actions={
          <>
            <a className="btn-secondary" href="/api/districts/export.csv">
              <Download className="h-4 w-4" /> Export CSV
            </a>
            {isSA && (
              <>
                <Button variant="secondary" onClick={() => fileRef.current?.click()}>
                  <Upload className="h-4 w-4" /> Import CSV
                </Button>
                <input ref={fileRef} type="file" accept=".csv,text/csv" hidden onChange={(e) => e.target.files?.[0] && importCsv(e.target.files[0])} />
                <Button onClick={() => setEdit({ resetPeriod: 'YEARLY', padWidth: 4, stateCode: '33', active: true, entityId: entities?.[0]?.id })}>
                  <Plus className="h-4 w-4" /> Add district
                </Button>
              </>
            )}
          </>
        }
      />
      <Input placeholder="Search district or code" value={q} onChange={(e) => setQ(e.target.value)} className="mb-4 max-w-sm" aria-label="Search districts" />
      {isLoading ? (
        <ListSkeleton />
      ) : !list.length ? (
        <EmptyState title="No districts match" body="Clear the search, or add a district." />
      ) : (
        <>
          {/* Phone: cards */}
          <ul className="space-y-2 md:hidden">
            {list.map((d) => (
              <li key={d.id} className="card flex items-center gap-3 p-4">
                <span className="grid h-10 w-12 place-items-center rounded-lg bg-navy-50 font-mono text-sm font-semibold text-navy-800">{d.code}</span>
                <div className="min-w-0 flex-1">
                  <p className="font-medium">
                    {d.name} {!d.active && <span className="chip bg-navy-50 text-ink-muted">inactive</span>}
                  </p>
                  {d.nameTa && <p className="text-sm text-ink-muted">{d.nameTa}</p>}
                  <p className="mt-1 font-mono text-xs text-ink-soft">Next PO {summary?.[d.id]?.PO.preview ?? '…'}</p>
                </div>
                {isSA && (
                  <button aria-label={`Edit ${d.name}`} className="rounded-lg p-3 text-navy-700 hover:bg-navy-50" onClick={() => setEdit(d)}>
                    <Pencil className="h-4 w-4" />
                  </button>
                )}
              </li>
            ))}
          </ul>
          {/* Desktop: table */}
          <div className="card hidden overflow-x-auto md:block">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>District</th>
                  <th>Tamil</th>
                  <th>Reset</th>
                  <th>Next PO</th>
                  <th>Next WO</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.map((d) => (
                  <tr key={d.id} className="hover:bg-navy-50/40">
                    <td className="font-mono font-semibold text-navy-800">{d.code}</td>
                    <td>{d.name}</td>
                    <td className="text-ink-soft">{d.nameTa}</td>
                    <td className="text-ink-soft">{d.resetPeriod.toLowerCase()}</td>
                    <td className="font-mono text-xs">{summary?.[d.id]?.PO.preview ?? '…'}</td>
                    <td className="font-mono text-xs">{summary?.[d.id]?.WO.preview ?? '…'}</td>
                    <td>{d.active ? <span className="chip bg-ok-bg text-ok">active</span> : <span className="chip bg-navy-50 text-ink-muted">inactive</span>}</td>
                    <td className="text-right">
                      {isSA && (
                        <button aria-label={`Edit ${d.name}`} className="rounded-lg p-2 text-navy-700 hover:bg-navy-50" onClick={() => setEdit(d)}>
                          <Pencil className="h-4 w-4" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {edit && (
        <DistrictEditor
          district={edit}
          summary={edit.id ? summary?.[edit.id] : undefined}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            mutate();
            mutateSummary();
          }}
        />
      )}
    </div>
  );
}

function DistrictEditor({
  district,
  summary,
  onClose,
  onSaved,
}: {
  district: Partial<District>;
  summary?: Summary[string];
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [d, setD] = useState<Partial<District>>(district);
  const [busy, setBusy] = useState(false);
  const [nextPo, setNextPo] = useState<number | null>(null);
  const [nextWo, setNextWo] = useState<number | null>(null);
  const set = (k: keyof District, v: any) => setD((x) => ({ ...x, [k]: v }));

  const save = async () => {
    setBusy(true);
    try {
      const body = {
        name: d.name,
        nameTa: d.nameTa || null,
        code: d.code,
        stateCode: d.stateCode,
        active: d.active,
        resetPeriod: d.resetPeriod,
        padWidth: d.padWidth,
        headerAddress: d.headerAddress || null,
        headerPhone: d.headerPhone || null,
        headerEmail: d.headerEmail || null,
      };
      const saved = d.id
        ? await api<District>(`/districts/${d.id}`, { method: 'PATCH', json: body })
        : await api<District>('/districts', { method: 'POST', json: { ...body, entityId: d.entityId } });
      if (nextPo) await api(`/districts/${saved.id}/numbering/PO`, { method: 'PUT', json: { nextValue: nextPo } });
      if (nextWo) await api(`/districts/${saved.id}/numbering/WO`, { method: 'PUT', json: { nextValue: nextWo } });
      toast.ok('District saved', { detail: 'New code and settings apply to new documents only.' });
      onSaved();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={d.id ? `Edit ${district.name}` : 'Add district'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={busy} onClick={save}>
            Save district
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-3">
        <Field label="Name (English)" className="col-span-2">
          <Input value={d.name ?? ''} onChange={(e) => set('name', e.target.value)} />
        </Field>
        <Field label="Name (Tamil, optional)" className="col-span-2">
          <Input value={d.nameTa ?? ''} onChange={(e) => set('nameTa', e.target.value)} lang="ta" />
        </Field>
        <Field label="Code" help="Used in numbers. Example: KK">
          <Input value={d.code ?? ''} maxLength={6} className="font-mono uppercase" onChange={(e) => set('code', e.target.value.toUpperCase())} />
        </Field>
        <Field label="GST state code" help="33 = Tamil Nadu">
          <Input value={d.stateCode ?? ''} inputMode="numeric" maxLength={2} onChange={(e) => set('stateCode', e.target.value)} />
        </Field>
        <Field label="Numbers start again">
          <select className="input" value={d.resetPeriod} onChange={(e) => set('resetPeriod', e.target.value)}>
            <option value="YEARLY">Yearly (1 April)</option>
            <option value="MONTHLY">Monthly</option>
            <option value="NEVER">Never</option>
          </select>
        </Field>
        <Field label="Digits in the number" help="4 gives 0001">
          <NumberInput value={d.padWidth ?? 4} decimals={0} onChange={(v) => set('padWidth', v ?? 4)} className="text-left" />
        </Field>
        <label className="col-span-2 flex min-h-[44px] items-center gap-3 text-sm">
          <input type="checkbox" className="h-5 w-5 accent-navy-800" checked={!!d.active} onChange={(e) => set('active', e.target.checked)} /> Active
        </label>
        <p className="col-span-2 mt-2 text-sm font-semibold text-ink">Different address on the PO (optional)</p>
        <Field label="Address at the top of the PO" className="col-span-2">
          <textarea className="input min-h-[72px]" value={d.headerAddress ?? ''} onChange={(e) => set('headerAddress', e.target.value)} />
        </Field>
        <Field label="Phone">
          <Input value={d.headerPhone ?? ''} inputMode="tel" onChange={(e) => set('headerPhone', e.target.value)} />
        </Field>
        <Field label="Email">
          <Input value={d.headerEmail ?? ''} inputMode="email" onChange={(e) => set('headerEmail', e.target.value)} />
        </Field>
        {d.id && summary && (
          <>
            <p className="col-span-2 mt-2 text-sm font-semibold text-ink">Next numbers (when moving from paper POs)</p>
            <Field label={`Next PO (now ${summary.PO.preview})`} help={`Must be above ${summary.PO.highestIssued}`}>
              <NumberInput value={nextPo} decimals={0} onChange={setNextPo} className="text-left" placeholder="Leave blank" />
            </Field>
            <Field label={`Next WO (now ${summary.WO.preview})`} help={`Must be above ${summary.WO.highestIssued}`}>
              <NumberInput value={nextWo} decimals={0} onChange={setNextWo} className="text-left" placeholder="Leave blank" />
            </Field>
          </>
        )}
      </div>
    </Modal>
  );
}
