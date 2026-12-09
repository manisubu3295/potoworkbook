'use client';
import { Pencil, Plus } from 'lucide-react';
import { ReactNode, useMemo, useState } from 'react';
import useSWR from 'swr';
import { api, fetcher } from '@/lib/api';
import { useToast } from './toast';
import { Button, EmptyState, Field, Input, ListSkeleton, Modal, NumberInput, SearchSelect, Option } from './ui';

export interface CrudField {
  key: string;
  label: string;
  type?: 'text' | 'number' | 'textarea' | 'checkbox' | 'select';
  options?: Option[];
  help?: string;
  required?: boolean;
  list?: boolean;
  wide?: boolean;
  render?: (row: any) => ReactNode;
}

/** Generic master-data list + editor (searchable list, cards on phone, modal editor). */
export function CrudSection({
  title,
  listUrl,
  createUrl,
  updateUrl,
  fields,
  canEdit,
  canCreate = canEdit,
  emptyBody,
  defaults = {},
  rowTitle,
  rowSubtitle,
}: {
  title: string;
  listUrl: string;
  createUrl?: string;
  updateUrl?: (row: any) => string;
  fields: CrudField[];
  canEdit: boolean;
  canCreate?: boolean;
  emptyBody: string;
  defaults?: Record<string, any>;
  rowTitle: (row: any) => ReactNode;
  rowSubtitle?: (row: any) => ReactNode;
}) {
  const toast = useToast();
  const { data, mutate, isLoading } = useSWR<any[]>(listUrl, fetcher);
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState<Record<string, any> | null>(null);
  const [busy, setBusy] = useState(false);
  const rows = useMemo(
    () => (data ?? []).filter((r) => !q || JSON.stringify(r).toLowerCase().includes(q.toLowerCase())),
    [data, q],
  );

  const save = async () => {
    if (!edit) return;
    const missing = fields.find((f) => f.required && (edit[f.key] == null || edit[f.key] === ''));
    if (missing) {
      toast.error({ message: `${missing.label} is required.` });
      return;
    }
    setBusy(true);
    try {
      const body: Record<string, any> = {};
      for (const f of fields) if (edit[f.key] !== undefined) body[f.key] = edit[f.key] === '' ? null : edit[f.key];
      if (edit.__new) await api(createUrl!, { method: 'POST', json: body });
      else await api(updateUrl!(edit), { method: 'PATCH', json: body });
      toast.ok(`${title.replace(/s$/, '')} saved`);
      setEdit(null);
      mutate();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Input placeholder={`Search ${title.toLowerCase()}`} value={q} onChange={(e) => setQ(e.target.value)} className="max-w-xs" aria-label={`Search ${title}`} />
        <div className="flex-1" />
        {canCreate && createUrl && (
          <Button onClick={() => setEdit({ __new: true, ...defaults })}>
            <Plus className="h-4 w-4" /> Add
          </Button>
        )}
      </div>
      {isLoading ? (
        <ListSkeleton rows={4} />
      ) : !rows.length ? (
        <EmptyState title={`No ${title.toLowerCase()} yet`} body={emptyBody} />
      ) : (
        <ul className="card divide-y divide-line">
          {rows.map((r, i) => (
            <li key={r.id ?? r.code ?? i} className="flex min-h-[60px] items-center gap-3 px-4 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{rowTitle(r)}</p>
                {rowSubtitle && <p className="truncate text-sm text-ink-muted">{rowSubtitle(r)}</p>}
              </div>
              {canEdit && updateUrl && (
                <button aria-label="Edit" className="rounded-lg p-3 text-navy-700 hover:bg-navy-50" onClick={() => setEdit({ ...r })}>
                  <Pencil className="h-4 w-4" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {edit && (
        <Modal
          open
          onClose={() => setEdit(null)}
          title={edit.__new ? `Add ${title.replace(/s$/, '').toLowerCase()}` : `Edit ${title.replace(/s$/, '').toLowerCase()}`}
          footer={
            <>
              <Button variant="secondary" onClick={() => setEdit(null)}>
                Cancel
              </Button>
              <Button loading={busy} onClick={save}>
                Save
              </Button>
            </>
          }
        >
          <div className="grid grid-cols-2 gap-3">
            {fields.map((f) => (
              <Field key={f.key} label={f.label + (f.required ? ' *' : '')} help={f.help} className={f.wide || f.type === 'textarea' ? 'col-span-2' : 'col-span-2 sm:col-span-1'}>
                {f.type === 'textarea' ? (
                  <textarea className="input min-h-[72px]" value={edit[f.key] ?? ''} onChange={(e) => setEdit({ ...edit, [f.key]: e.target.value })} />
                ) : f.type === 'number' ? (
                  <NumberInput value={edit[f.key] == null ? null : Number(edit[f.key])} onChange={(v) => setEdit({ ...edit, [f.key]: v })} className="text-left" />
                ) : f.type === 'checkbox' ? (
                  <label className="flex min-h-[44px] items-center gap-3 text-sm">
                    <input type="checkbox" className="h-5 w-5 accent-navy-800" checked={!!edit[f.key]} onChange={(e) => setEdit({ ...edit, [f.key]: e.target.checked })} /> Yes
                  </label>
                ) : f.type === 'select' ? (
                  <SearchSelect ariaLabel={f.label} value={edit[f.key]} options={f.options ?? []} onChange={(v) => setEdit({ ...edit, [f.key]: v })} />
                ) : (
                  <Input value={edit[f.key] ?? ''} onChange={(e) => setEdit({ ...edit, [f.key]: e.target.value })} />
                )}
              </Field>
            ))}
          </div>
        </Modal>
      )}
    </section>
  );
}
