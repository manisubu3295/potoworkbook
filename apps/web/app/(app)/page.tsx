'use client';
import clsx from 'clsx';
import { Building2, CalendarRange, CheckSquare, ChevronRight, MapPin, Pencil, Plus, Search } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import useSWR from 'swr';
import { api, fetcher } from '@/lib/api';
import { useFy } from '@/lib/fy';
import { useSession } from '@/lib/session';
import { useToast } from '@/components/toast';
import { Button, EmptyState, Field, Modal, SearchSelect, Skeleton } from '@/components/ui';

interface SiteRow {
  id: string;
  name: string;
  code: string | null;
  district: { id: string; name: string; code: string };
  setupDone: boolean;
  toCheck: number;
  pending: number;
  approved: number;
}

/** S2 Home: choose the financial year, then the site. */
export default function HomePage() {
  const { me } = useSession();
  const { fy, years, setFy } = useFy();
  const [changing, setChanging] = useState(false);
  if (!me || !years) return <Skeleton className="h-64" />;
  if (!fy || changing) return <YearPicker years={years} current={fy} onPick={async (v) => (await setFy(v), setChanging(false))} onCancel={fy ? () => setChanging(false) : undefined} />;
  return <SitePicker fy={fy} onChangeYear={() => setChanging(true)} />;
}

function YearPicker({ years, current, onPick, onCancel }: { years: NonNullable<ReturnType<typeof useFy>['years']>; current: string | null; onPick: (fy: string) => void; onCancel?: () => void }) {
  return (
    <div className="mx-auto max-w-2xl animate-fadeUp">
      <p className="text-sm text-ink-muted">Step 1 of 2</p>
      <h1 className="h-page">Choose the financial year</h1>
      <p className="mt-1 text-sm text-ink-muted">April to March. You can change it any time from the top of the home screen.</p>
      <ul className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3">
        {years.options.map((o) => {
          const isNow = o.label === years.current;
          return (
            <li key={o.label}>
              <button
                onClick={() => onPick(o.label)}
                className={clsx(
                  'flex min-h-[84px] w-full flex-col items-start justify-center rounded-xl border px-4 py-3 text-left transition hover:border-navy-400',
                  o.label === current ? 'border-navy-700 bg-navy-50 ring-1 ring-navy-700' : 'border-line bg-white',
                )}
              >
                <span className="text-lg font-semibold tabular-nums">
                  {o.start}–{String(o.start + 1)}
                </span>
                <span className="text-xs text-ink-muted">{isNow ? 'Current year' : `FY ${o.label}`}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {onCancel && (
        <button className="btn-ghost mt-4" onClick={onCancel}>
          Keep {current}
        </button>
      )}
    </div>
  );
}

function SitePicker({ fy, onChangeYear }: { fy: string; onChangeYear: () => void }) {
  const { can } = useSession();
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const { data: sites, isLoading, mutate } = useSWR<SiteRow[]>(`/workspace/sites?fy=${fy}`, fetcher);
  const { data: dash } = useSWR<{ counts: { pendingApproval: number } }>(can('approve') ? '/dashboard' : null, fetcher);
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (sites ?? []).filter((x) => !s || x.name.toLowerCase().includes(s) || x.district.name.toLowerCase().includes(s));
  }, [sites, q]);

  return (
    <div className="animate-fadeUp space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <button onClick={onChangeYear} className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full bg-navy-50 px-3 text-sm font-medium text-navy-800 hover:bg-navy-100" aria-label={`Financial year ${fy}. Change year`}>
            <CalendarRange className="h-4 w-4" /> FY {fy} <span className="text-ink-muted">· change</span>
          </button>
          <h1 className="h-page mt-2">Choose the site</h1>
        </div>
        {can('upload') && (
          <Button variant="secondary" onClick={() => setAdding(true)}>
            <Plus className="h-4 w-4" /> Add site
          </Button>
        )}
      </div>

      {can('approve') && (dash?.counts.pendingApproval ?? 0) > 0 && (
        <Link href="/approvals" className="flex min-h-[56px] items-center gap-3 rounded-xl border border-attention-ring bg-attention-bg px-4 text-sm">
          <CheckSquare className="h-5 w-5 text-attention" />
          <span className="flex-1 font-medium">{dash!.counts.pendingApproval} order(s) waiting for your approval</span>
          <ChevronRight className="h-5 w-5" />
        </Link>
      )}

      {(sites?.length ?? 0) > 6 && (
        <label className="relative block">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" />
          <input className="input pl-9" placeholder="Search site or district" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search sites" />
        </label>
      )}

      {isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-28" />
          ))}
        </div>
      ) : !sites?.length ? (
        <EmptyState
          title="No sites yet"
          body={can('upload') ? 'Add the first site, for example “Arani” in Tiruvannamalai district.' : 'Ask an admin to add your sites and give you access to their districts.'}
          action={can('upload') ? <Button onClick={() => setAdding(true)}>Add site</Button> : undefined}
        />
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((s) => (
            <li key={s.id} className="relative">
              <Link href={`/sites/${s.id}`} className="card flex min-h-[112px] flex-col justify-between p-4 transition hover:border-navy-300 hover:shadow-lift">
                <div className="flex items-start gap-3">
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-navy-50 text-navy-700">
                    <Building2 className="h-5 w-5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold">
                      {s.name} {s.code && <span className="ml-1 text-xs font-medium text-navy-700">{s.code}</span>}
                    </p>
                    <p className="flex items-center gap-1 text-xs text-ink-muted">
                      <MapPin className="h-3 w-3" /> {s.district.name}
                    </p>
                  </div>
                  <ChevronRight className="h-5 w-5 text-ink-faint" />
                </div>
                <div className="mt-3 flex flex-wrap gap-1.5 text-xs">
                  {!s.setupDone ? (
                    <span className="chip bg-attention-bg text-attention">Set up site</span>
                  ) : (
                    !s.code && <span className="chip bg-attention-bg text-attention">Add site code</span>
                  )}
                  {s.toCheck > 0 && <span className="chip bg-attention-bg text-attention">{s.toCheck} to check</span>}
                  {s.pending > 0 && <span className="chip bg-navy-50 text-navy-700">{s.pending} awaiting approval</span>}
                  {s.approved > 0 && <span className="chip bg-ok-bg text-ok">{s.approved} approved</span>}
                  {s.setupDone && !s.toCheck && !s.pending && !s.approved && <span className="text-ink-faint">Nothing in {fy} yet</span>}
                </div>
              </Link>
              {can('upload') && s.setupDone && (
                <Link
                  href={`/sites/${s.id}?edit=1`}
                  aria-label={`Edit ${s.name}: name, code and addresses`}
                  className="absolute bottom-2 right-2 grid h-10 w-10 place-items-center rounded-lg text-ink-muted hover:bg-navy-50 hover:text-navy-800"
                >
                  <Pencil className="h-4 w-4" />
                </Link>
              )}
            </li>
          ))}
          {!shown.length && <li className="text-sm text-ink-muted">No site matches “{q}”.</li>}
        </ul>
      )}
      {adding && <AddSite onClose={() => setAdding(false)} onAdded={() => (mutate(), setAdding(false))} />}
    </div>
  );
}

function AddSite({ onClose, onAdded }: { onClose: () => void; onAdded: () => void }) {
  const { me, rememberPrefs } = useSession();
  const toast = useToast();
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [districtId, setDistrictId] = useState<string>(me?.prefs?.districtId ?? (me?.districts.length === 1 ? me.districts[0].id : ''));
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      open
      onClose={onClose}
      title="Add site"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={busy}
            disabled={!name.trim() || !districtId || (code.length > 0 && code.length < 2)}
            onClick={async () => {
              setBusy(true);
              try {
                await api('/workspace/sites', { method: 'POST', json: { name: name.trim(), districtId, code: code || undefined } });
                rememberPrefs({ districtId });
                toast.ok(`Site "${name.trim()}" added`);
                onAdded();
              } catch (e) {
                toast.error(e);
              } finally {
                setBusy(false);
              }
            }}
          >
            Add site
          </Button>
        </>
      }
    >
      <Field label="Site name" help="One city can have several sites, e.g. Chennai - Kelambakkam, Chennai - Kovur.">
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </Field>
      <Field label="District" className="mt-3">
        <SearchSelect ariaLabel="District" value={districtId} onChange={setDistrictId} options={(me?.districts ?? []).map((d) => ({ value: d.id, label: d.name, hint: d.code })).sort((a, b) => a.label.localeCompare(b.label))} placeholder="Pick district" />
      </Field>
      <Field label="Site code" help="2 or 3 letters, used in order numbers like AV/KK/03. You can also add it when you first open the site." className="mt-3">
        <input
          className="input w-32 uppercase tracking-wider"
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3))}
          autoCapitalize="characters"
          placeholder="KK"
        />
      </Field>
      <p className="help mt-3">You fill in the addresses the first time you open the site.</p>
    </Modal>
  );
}
