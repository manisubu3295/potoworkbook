'use client';
import { Pencil, Plus } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import useSWR from 'swr';
import { api, fetcher } from '@/lib/api';
import { useToast } from '@/components/toast';
import { useSession } from '@/lib/session';
import { Button, Field, Input, ListSkeleton, Modal, PageHeader } from '@/components/ui';

interface U {
  id?: string;
  email: string;
  name: string;
  role: 'SUPER_ADMIN' | 'ADMIN' | 'STAFF' | 'VIEWER';
  active?: boolean;
  districtIds: string[];
  lockedUntil?: string | null;
  totpEnabled?: boolean;
}

const ROLE_HELP: Record<U['role'], string> = {
  SUPER_ADMIN: 'Support. Everything, on every district.',
  ADMIN: 'Every option in the app: bills, quotations, orders (approved ones too), reports, settings and users.',
  STAFF: 'Old role, no longer used. Pick Admin or Viewer for this person.',
  VIEWER: 'Sees everything and prints reports. Can change only the dates: indent, bill and quotation dates, even after approval.',
};
const ROLE_NAME: Record<U['role'], string> = { SUPER_ADMIN: 'Super Admin', ADMIN: 'Admin', STAFF: 'Staff (pick a new role)', VIEWER: 'Viewer' };

export default function UsersPage() {
  const { data, mutate, isLoading } = useSWR<U[]>('/users', fetcher);
  const { data: districts } = useSWR<any[]>('/districts', fetcher);
  const [edit, setEdit] = useState<(U & { password?: string }) | null>(null);
  const { me } = useSession();
  const isSuper = me?.role === 'SUPER_ADMIN';
  const legacy = data?.filter((u) => u.role === 'STAFF' && u.active) ?? [];
  return (
    <div className="animate-fadeUp">
      <PageHeader
        title="Users"
        back={<Link href="/settings" className="mb-1 inline-block text-sm text-navy-700">← Settings</Link>}
        actions={
          <Button onClick={() => setEdit({ email: '', name: '', role: 'ADMIN', districtIds: [], active: true })}>
            <Plus className="h-4 w-4" /> Add user
          </Button>
        }
      />
      {legacy.length > 0 && (
        <p className="mb-3 rounded-lg border border-attention-ring bg-attention-bg px-3 py-2 text-sm">
          {legacy.length === 1 ? '1 user still has' : `${legacy.length} users still have`} the old Staff role: {legacy.map((u) => u.name).join(', ')}. Open each one and pick Admin or Viewer.
        </p>
      )}
      {isLoading ? (
        <ListSkeleton />
      ) : (
        <ul className="card divide-y divide-line">
          {data?.map((u) => (
            <li key={u.id} className="flex min-h-[64px] items-center gap-3 px-4 py-2">
              <div className="grid h-10 w-10 place-items-center rounded-full bg-navy-50 text-sm font-semibold text-navy-800">
                {u.name
                  .split(' ')
                  .map((p) => p[0])
                  .slice(0, 2)
                  .join('')}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">
                  {u.name} {!u.active && <span className="chip bg-navy-50 text-ink-muted">inactive</span>}
                  {u.lockedUntil && new Date(u.lockedUntil) > new Date() && <span className="chip ml-1 bg-danger-bg text-danger">locked</span>}
                </p>
                <p className="truncate text-sm text-ink-muted">
                  {u.email} · <span className={u.role === 'STAFF' ? 'font-medium text-danger' : undefined}>{ROLE_NAME[u.role]}</span> · {u.role === 'SUPER_ADMIN' ? 'all districts' : `${u.districtIds.length} district(s)`}
                </p>
              </div>
              {(isSuper || u.role !== 'SUPER_ADMIN') && (
                <button aria-label={`Edit ${u.name}`} className="rounded-lg p-3 text-navy-700 hover:bg-navy-50" onClick={() => setEdit({ ...u })}>
                  <Pencil className="h-4 w-4" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {edit && <UserEditor isSuper={isSuper} user={edit} districts={districts ?? []} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); mutate(); }} />}
    </div>
  );
}

function UserEditor({ isSuper, user, districts, onClose, onSaved }: { isSuper: boolean; user: U & { password?: string }; districts: any[]; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [u, setU] = useState(user);
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState('');
  const shown = useMemo(() => districts.filter((d) => !q || d.name.toLowerCase().includes(q.toLowerCase())), [districts, q]);
  const toggle = (id: string) => setU((x) => ({ ...x, districtIds: x.districtIds.includes(id) ? x.districtIds.filter((d) => d !== id) : [...x.districtIds, id] }));
  const save = async () => {
    setBusy(true);
    try {
      if (u.id) {
        await api(`/users/${u.id}`, { method: 'PATCH', json: { name: u.name, role: u.role, active: u.active, districtIds: u.districtIds, password: u.password || undefined } });
      } else {
        await api('/users', { method: 'POST', json: u });
      }
      toast.ok('User saved');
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
      title={u.id ? `Edit ${user.name}` : 'Add user'}
      footer={
        <>
          {u.id && user.lockedUntil && (
            <Button variant="ghost" onClick={async () => { await api(`/users/${u.id}`, { method: 'PATCH', json: { unlock: true } }); toast.ok('Account unlocked'); onSaved(); }}>
              Unlock
            </Button>
          )}
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={busy} onClick={save}>Save user</Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Full name">
          <Input value={u.name} onChange={(e) => setU({ ...u, name: e.target.value })} />
        </Field>
        <Field label="Email">
          <Input type="email" disabled={!!u.id} value={u.email} onChange={(e) => setU({ ...u, email: e.target.value })} />
        </Field>
        <Field label={u.id ? 'Reset password (optional)' : 'Password'} help={u.id ? 'Type a new password to reset it, then tell the person. At least 8 characters with letters and numbers.' : 'At least 8 characters with letters and numbers.'}>
          <Input type="password" autoComplete="new-password" value={u.password ?? ''} onChange={(e) => setU({ ...u, password: e.target.value })} />
        </Field>
        <Field label="Role" help={ROLE_HELP[u.role]}>
          <select className="input" value={u.role} onChange={(e) => setU({ ...u, role: e.target.value as U['role'] })}>
            {u.role === 'STAFF' && <option value="STAFF" disabled>Staff (old role): pick one below</option>}
            <option value="ADMIN">Admin</option>
            <option value="VIEWER">Viewer</option>
            {(isSuper || u.role === 'SUPER_ADMIN') && <option value="SUPER_ADMIN">Super Admin (support)</option>}
          </select>
        </Field>
        {u.id && (
          <label className="flex min-h-[44px] items-center gap-3 text-sm">
            <input type="checkbox" className="h-5 w-5 accent-navy-800" checked={!!u.active} onChange={(e) => setU({ ...u, active: e.target.checked })} /> Active
          </label>
        )}
        {u.role !== 'SUPER_ADMIN' && (
          <div>
            <p className="label">Districts ({u.districtIds.length} selected)</p>
            <Input placeholder="Filter districts" value={q} onChange={(e) => setQ(e.target.value)} className="mb-2" />
            <div className="grid max-h-56 grid-cols-2 gap-1 overflow-auto rounded-lg border border-line p-2">
              {shown.map((d) => (
                <label key={d.id} className="flex min-h-[40px] items-center gap-2 rounded px-2 text-sm hover:bg-navy-50">
                  <input type="checkbox" className="h-4 w-4 accent-navy-800" checked={u.districtIds.includes(d.id)} onChange={() => toggle(d.id)} />
                  {d.name}
                </label>
              ))}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
