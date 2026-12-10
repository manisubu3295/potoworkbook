'use client';
import clsx from 'clsx';
import { Camera, CheckCircle2, FileText, FileUp, ImageIcon, Loader2, Trash2, WifiOff } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import useSWR from 'swr';
import { api, ApiError, fetcher, upload } from '@/lib/api';
import { queuedUploads, queueUpload, removeQueuedUpload } from '@/lib/offline';
import { useT } from '@/lib/i18n';
import { useSession } from '@/lib/session';
import { useToast } from '@/components/toast';
import { Button, EmptyState, Field, Modal, PageHeader, SearchSelect, Stepper } from '@/components/ui';

interface Site {
  id: string;
  name: string;
  districtId: string;
}
interface Entity {
  id: string;
  name: string;
  shortCode: string;
}
interface FileStatus {
  id: string;
  originalName: string;
  status: 'UPLOADED' | 'EXTRACTING' | 'DONE' | 'FAILED';
  progress: number;
  error: string | null;
  bills: { id: string; status: string; vendorName: string | null; billNo: string | null }[];
}

const ACCEPT = 'application/pdf,image/jpeg,image/png,image/heic,image/heif,image/webp,.heic,.heif,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.docx';
const MAX_MB = 25;

function fileIcon(f: File) {
  if (f.type.startsWith('image/') || /\.(heic|heif)$/i.test(f.name)) return ImageIcon;
  return FileText;
}

interface Preset {
  site: { id: string; name: string; district: { id: string; name: string }; entity: { id: string; name: string } };
}

export default function ScanPage() {
  return (
    <Suspense>
      <Scan />
    </Suspense>
  );
}

/**
 * S3: upload or photograph a bill. Step 1.
 * Opened from a site (?siteId=&orderType=PO|WO) the site is fixed; opened from a purchase (?forBillId=) it takes the
 * vendor's real quotation for that purchase.
 */
function Scan() {
  const sp = useSearchParams();
  const presetSiteId = sp.get('siteId');
  const orderType = sp.get('orderType') === 'WO' ? 'WO' : sp.get('orderType') === 'PO' ? 'PO' : null;
  const forBillId = sp.get('forBillId');
  const { data: preset } = useSWR<Preset>(presetSiteId ? `/workspace/sites/${presetSiteId}` : null, fetcher);
  const t = useT();
  const router = useRouter();
  const toast = useToast();
  const { me, can, rememberPrefs } = useSession();
  const { data: entities } = useSWR<Entity[]>('/entities', fetcher);
  const prefs = me?.prefs ?? {};
  const [entityId, setEntityId] = useState<string>('');
  const [districtId, setDistrictId] = useState<string>('');
  const [siteId, setSiteId] = useState<string>('');
  const [kind, setKind] = useState<'BILL' | 'QUOTATION'>('BILL');
  const [note, setNote] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [pct, setPct] = useState(0);
  const [uploaded, setUploaded] = useState<string[]>([]);
  const [queued, setQueued] = useState(0);
  const camRef = useRef<HTMLInputElement>(null);
  const pickRef = useRef<HTMLInputElement>(null);

  // smart defaults: last entity, district and site
  useEffect(() => {
    if (!me) return;
    setDistrictId((d) => d || (me.districts.some((x) => x.id === prefs.districtId) ? prefs.districtId : me.districts.length === 1 ? me.districts[0].id : ''));
  }, [me, prefs.districtId]);
  useEffect(() => {
    if (!entities?.length) return;
    setEntityId((e) => e || (entities.some((x) => x.id === prefs.entityId) ? prefs.entityId : entities[0].id));
  }, [entities, prefs.entityId]);
  const { data: sites, mutate: mutateSites } = useSWR<Site[]>(districtId ? `/sites?districtId=${districtId}` : null, fetcher);
  useEffect(() => {
    if (!sites) return;
    setSiteId((s) => (sites.some((x) => x.id === s) ? s : sites.some((x) => x.id === prefs.siteId) ? prefs.siteId : sites.length === 1 ? sites[0].id : ''));
  }, [sites, prefs.siteId]);

  const districtOptions = useMemo(
    () => (me?.districts ?? []).map((d) => ({ value: d.id, label: d.name, hint: d.code })).sort((a, b) => a.label.localeCompare(b.label)),
    [me],
  );

  // files picked while offline are sent when the connection returns
  const flushQueue = useCallback(async () => {
    const q = await queuedUploads();
    setQueued(q.length);
    for (const item of q) {
      const form = new FormData();
      for (const [k, v] of Object.entries(item.fields)) form.append(k, v);
      for (const f of item.files) form.append('files', new File([f.data], f.name, { type: f.type }));
      try {
        await upload('/files', form);
        await removeQueuedUpload(item.id);
        toast.ok(`Uploaded ${item.files.length} file(s) saved while offline`);
      } catch {
        break;
      }
    }
    setQueued((await queuedUploads()).length);
  }, [toast]);
  useEffect(() => {
    flushQueue();
    window.addEventListener('online', flushQueue);
    return () => window.removeEventListener('online', flushQueue);
  }, [flushQueue]);

  const addFiles = (list: FileList | null) => {
    if (!list) return;
    const next = [...files];
    for (const f of Array.from(list)) {
      if (f.size > MAX_MB * 1024 * 1024) {
        toast.error({ message: `${f.name} is larger than ${MAX_MB} MB.`, fix: 'Take the photo again at a lower resolution or split the PDF.' });
        continue;
      }
      if (!next.some((x) => x.name === f.name && x.size === f.size)) next.push(f);
    }
    setFiles(next);
  };

  const eff = preset ? { entityId: preset.site.entity.id, districtId: preset.site.district.id, siteId: preset.site.id } : { entityId, districtId, siteId };
  const effKind = forBillId ? 'QUOTATION' : kind;
  const ready = !!(eff.entityId && eff.districtId && eff.siteId && files.length);

  type Seen = { id: string; sha256: string; originalName: string; createdAt: string; bills: { id: string; billNo: string | null; status: string }[] };
  const [seenBefore, setSeenBefore] = useState<Seen[] | null>(null);

  /** Same file uploaded before? Offer to open it instead of reading it again (and making a second copy). */
  async function checkThenSubmit() {
    if (!ready) return;
    try {
      if (globalThis.crypto?.subtle) {
        const hashes = await Promise.all(
          files.map(async (f) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await f.arrayBuffer()))].map((b) => b.toString(16).padStart(2, '0')).join('')),
        );
        const r = await api<{ found: Seen[] }>(`/files/check?sha256=${hashes.join(',')}`);
        if (r.found.length) {
          setSeenBefore(r.found);
          return;
        }
      }
    } catch {
      // offline or no crypto: upload as usual; the server still warns before saving a duplicate
    }
    await submit();
  }

  async function submit() {
    if (!ready) return;
    setSeenBefore(null);
    setBusy(true);
    setPct(0);
    const fields: Record<string, string> = { ...eff, kind: effKind, ...(note.trim() ? { note: note.trim() } : {}) };
    if (orderType && effKind === 'BILL') fields.orderType = orderType;
    if (forBillId) fields.forBillId = forBillId;
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    for (const f of files) form.append('files', f);
    try {
      const r = await upload<{ files: { id: string; name: string; sameFileUploadedBefore: unknown }[] }>('/files', form, setPct);
      rememberPrefs(eff);
      const dup = r.files.filter((f) => f.sameFileUploadedBefore);
      if (dup.length) toast.info(`${dup.map((d) => d.name).join(', ')} was uploaded before. You will be warned again before saving.`);
      setUploaded(r.files.map((f) => f.id));
      setFiles([]);
      setNote('');
    } catch (e) {
      if (e instanceof ApiError && e.status === 0) {
        await queueUpload({
          id: `${Date.now()}`,
          files: files.map((f) => ({ name: f.name, type: f.type, data: f })),
          fields,
          queuedAt: Date.now(),
        });
        setQueued((q) => q + 1);
        setFiles([]);
        toast.info('No connection. The bill is saved on this phone and will upload automatically.');
      } else toast.error(e);
    } finally {
      setBusy(false);
    }
  }

  if (me && !can('upload')) {
    return <EmptyState title="Viewing only" body="Your account can view bills and orders but not upload. Ask an admin if you need to scan bills." />;
  }

  if (uploaded.length) return <Reading fileIds={uploaded} onMore={() => setUploaded([])} backTo={forBillId ? `/purchases/${forBillId}` : presetSiteId ? `/sites/${presetSiteId}${orderType ? `?type=${orderType}` : ''}` : null} />;

  return (
    <div className="mx-auto max-w-2xl">
      <Stepper step={0} />
      <PageHeader
        title={forBillId ? 'Add a vendor quotation' : orderType === 'WO' ? 'Upload bill for a Work Order' : orderType === 'PO' ? 'Upload bill for a Purchase Order' : t('scanBill')}
        subtitle={
          forBillId
            ? 'Photograph or pick the quotation the vendor actually sent. It is read like a bill and attached to this purchase.'
            : 'Photograph the bill or pick the PDF the site sent. One PDF may hold several bills from the same store; they become one purchase.'
        }
      />

      {queued > 0 && (
        <div className="mb-4 flex items-center gap-2 rounded-lg border border-attention-ring bg-attention-bg px-3 py-2 text-sm text-attention">
          <WifiOff className="h-4 w-4" /> {queued} upload(s) waiting for a connection. They will be sent automatically.
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <button
          type="button"
          onClick={() => camRef.current?.click()}
          className="flex min-h-[120px] flex-col items-center justify-center gap-2 rounded-2xl bg-navy-800 px-4 text-white shadow-card transition hover:bg-navy-900 active:scale-[0.99]"
        >
          <Camera className="h-8 w-8" aria-hidden />
          <span className="text-base font-semibold">Take photo</span>
          <span className="text-xs text-navy-100">Flat, in good light, whole bill in frame</span>
        </button>
        <button
          type="button"
          onClick={() => pickRef.current?.click()}
          className="flex min-h-[120px] flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-navy-200 bg-white px-4 text-navy-800 transition hover:border-navy-400 hover:bg-navy-50/50"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            addFiles(e.dataTransfer.files);
          }}
        >
          <FileUp className="h-8 w-8" aria-hidden />
          <span className="text-base font-semibold">Choose files</span>
          <span className="text-xs text-ink-muted">PDF, JPG, PNG, HEIC or Word · up to {MAX_MB} MB</span>
        </button>
        <input ref={camRef} type="file" accept="image/*" capture="environment" multiple className="hidden" onChange={(e) => (addFiles(e.target.files), (e.target.value = ''))} />
        <input ref={pickRef} type="file" accept={ACCEPT} multiple className="hidden" onChange={(e) => (addFiles(e.target.files), (e.target.value = ''))} />
      </div>

      {files.length > 0 && (
        <ul className="card mt-4 divide-y divide-line" aria-label="Files to upload">
          {files.map((f, i) => {
            const Icon = fileIcon(f);
            return (
              <li key={`${f.name}-${i}`} className="flex min-h-[56px] items-center gap-3 px-4 py-2">
                <Icon className="h-5 w-5 shrink-0 text-navy-700" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{f.name}</p>
                  <p className="text-xs text-ink-muted">{(f.size / 1024 / 1024).toFixed(1)} MB</p>
                </div>
                <button aria-label={`Remove ${f.name}`} className="rounded-lg p-2.5 text-ink-muted hover:bg-danger-bg hover:text-danger" onClick={() => setFiles(files.filter((_, j) => j !== i))}>
                  <Trash2 className="h-4 w-4" />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <div className="card mt-5 space-y-4 p-4">
        {preset ? (
          <p className="text-sm">
            <span className="text-ink-muted">Site </span>
            <span className="font-semibold">{preset.site.name}</span>
            <span className="text-ink-muted"> · {preset.site.district.name}</span>
          </p>
        ) : presetSiteId ? (
          <p className="text-sm text-ink-muted">Loading site…</p>
        ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {(entities?.length ?? 0) > 1 && (
            <Field label={t('entity')}>
              <SearchSelect ariaLabel="Organisation" value={entityId} onChange={setEntityId} options={(entities ?? []).map((e) => ({ value: e.id, label: e.name, hint: e.shortCode }))} />
            </Field>
          )}
          <Field label={t('district')}>
            <SearchSelect ariaLabel="District" value={districtId} onChange={(v) => (setDistrictId(v), setSiteId(''))} options={districtOptions} placeholder="Pick district" />
          </Field>
          <Field label={t('site')} help={districtId && sites && !sites.length ? 'No sites in this district yet. Type a name to add one.' : undefined}>
            <SearchSelect
              ariaLabel="Site"
              value={siteId}
              onChange={setSiteId}
              disabled={!districtId}
              options={(sites ?? []).map((s) => ({ value: s.id, label: s.name }))}
              placeholder={districtId ? 'Pick site' : 'Pick district first'}
              onCreate={
                can('masters')
                  ? async (name) => {
                      try {
                        const s = await api<Site>('/sites', { method: 'POST', json: { name, districtId } });
                        await mutateSites();
                        setSiteId(s.id);
                        toast.ok(`Site "${name}" added`);
                      } catch (e) {
                        toast.error(e);
                      }
                    }
                  : undefined
              }
              createLabel={(q) => `Add site "${q}"`}
            />
          </Field>
        </div>
        )}
        {!forBillId && !orderType && (
        <fieldset>
          <legend className="label">This is a</legend>
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                ['BILL', 'Vendor bill', 'Bill or invoice for goods or work already supplied'],
                ['QUOTATION', 'Quotation', 'A real quotation received from a vendor'],
              ] as const
            ).map(([k, label, help]) => (
              <label key={k} className={clsx('flex min-h-[64px] cursor-pointer flex-col justify-center rounded-lg border px-3 py-2', kind === k ? 'border-navy-600 bg-navy-50 ring-1 ring-navy-600' : 'border-line')}>
                <input type="radio" name="kind" className="sr-only" checked={kind === k} onChange={() => setKind(k)} />
                <span className="text-sm font-semibold">{label}</span>
                <span className="text-xs text-ink-muted">{help}</span>
              </label>
            ))}
          </div>
        </fieldset>
        )}
        <Field label={t('note')} help="For example: cement for block B, sent by the site engineer.">
          <input className="input" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>

      <div className="sticky bottom-[72px] z-10 mt-5 bg-white/90 py-3 backdrop-blur md:bottom-0">
        {busy && (
          <div className="mb-2 h-1.5 overflow-hidden rounded-full bg-navy-50" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full bg-navy-700 transition-all" style={{ width: `${pct}%` }} />
          </div>
        )}
        <Button className="w-full text-base" loading={busy} disabled={!ready} onClick={checkThenSubmit}>
          {busy ? `Uploading… ${pct}%` : files.length > 1 ? `Upload ${files.length} files and read them` : 'Upload and read bill'}
        </Button>
        {!ready && !busy && (
          <p className="mt-2 text-center text-xs text-ink-muted">
            {!files.length ? 'Take a photo or choose a file to continue.' : !eff.districtId ? 'Pick the district.' : !eff.siteId ? 'Pick the site.' : ''}
          </p>
        )}
      </div>
      <Modal
        open={!!seenBefore}
        onClose={() => setSeenBefore(null)}
        title="Already uploaded"
        footer={
          <>
            <Button variant="secondary" onClick={() => setSeenBefore(null)}>
              Cancel
            </Button>
            <Button variant="secondary" loading={busy} onClick={submit}>
              Upload again anyway
            </Button>
          </>
        }
      >
        <p className="text-sm text-ink-soft">This file is already in the app. Open it and carry on there, so the same purchase is not entered twice.</p>
        <ul className="mt-3 space-y-2">
          {(seenBefore ?? []).map((f) => (
            <li key={f.id} className="rounded-lg border border-line p-3 text-sm">
              <div className="font-medium">{f.originalName}</div>
              <div className="text-xs text-ink-muted">Uploaded {new Date(f.createdAt).toLocaleDateString('en-IN')}</div>
              <div className="mt-2 flex flex-wrap gap-2">
                {f.bills.length ? (
                  f.bills.map((b) => (
                    <Link key={b.id} href={`/bills/${b.id}`} className="btn-primary min-h-[40px] text-sm">
                      Open bill {b.billNo ?? ''}
                    </Link>
                  ))
                ) : (
                  <span className="text-xs text-ink-muted">Still being read.</span>
                )}
              </div>
            </li>
          ))}
        </ul>
      </Modal>
    </div>
  );
}

/** After upload: show reading progress; open the bill when it is ready. The user may leave; a notification follows. */
function Reading({ fileIds, onMore, backTo }: { fileIds: string[]; onMore: () => void; backTo: string | null }) {
  const router = useRouter();
  const [states, setStates] = useState<Record<string, FileStatus>>({});
  const [startedAt] = useState(() => Date.now());
  const [, force] = useState(0);
  useEffect(() => {
    const h = setInterval(() => force((n) => n + 1), 5000);
    return () => clearInterval(h);
  }, []);
  useEffect(() => {
    let stop = false;
    const tick = async () => {
      const next: Record<string, FileStatus> = {};
      for (const id of fileIds) next[id] = await api<FileStatus>(`/files/${id}`).catch(() => states[id]);
      if (stop) return;
      setStates(next);
      const all = Object.values(next);
      if (all.length === fileIds.length && all.every((f) => f && (f.status === 'DONE' || f.status === 'FAILED'))) {
        const bills = all.flatMap((f) => f.bills);
        if (bills.length === 1) router.replace(`/bills/${bills[0].id}`);
        return;
      }
      setTimeout(tick, 2000);
    };
    tick();
    return () => {
      stop = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileIds.join(',')]);

  const all = fileIds.map((id) => states[id]);
  const done = all.every((f) => f && (f.status === 'DONE' || f.status === 'FAILED'));
  const bills = all.flatMap((f) => f?.bills ?? []);
  const waited = !done && Date.now() - startedAt > 60_000;
  // not picked up at all: the reader (worker) is busy or not running
  const notStarted = waited && all.every((f) => !f || f.status === 'UPLOADED');
  // picked up but still early: a scanned PDF with many pages takes a few minutes
  const longRead = waited && !notStarted;
  return (
    <div className="mx-auto max-w-2xl">
      <Stepper step={done ? 1 : 0} />
      <PageHeader title={done ? 'Bills are ready to check' : 'Reading your bill…'} subtitle={done ? 'Open each bill, check the marked fields and save.' : 'Usually under a minute. You can leave this screen.'} />
      {notStarted && (
        <p className="mb-3 rounded-lg border border-attention-ring bg-attention-bg px-3 py-2 text-sm">
          Waiting for the reader. Your bill is saved and will be read when it is free. You can leave this screen. If it is still waiting after 10 minutes, tell your admin.
        </p>
      )}
      {longRead && (
        <p className="mb-3 rounded-lg border border-line bg-navy-50/60 px-3 py-2 text-sm">
          Still reading. Scanned bills with many pages take a few minutes. You can leave this screen; we will tell you when it is done.
        </p>
      )}
      <ul className="card divide-y divide-line">
        {fileIds.map((id) => {
          const f = states[id];
          return (
            <li key={id} className="px-4 py-3">
              <div className="flex items-center gap-3">
                {!f || f.status === 'UPLOADED' || f.status === 'EXTRACTING' ? (
                  <Loader2 className="h-5 w-5 animate-spin text-navy-700" aria-hidden />
                ) : f.status === 'FAILED' ? (
                  <FileText className="h-5 w-5 text-danger" aria-hidden />
                ) : (
                  <CheckCircle2 className="h-5 w-5 text-ok" aria-hidden />
                )}
                <p className="min-w-0 flex-1 truncate text-sm font-medium">{f?.originalName ?? 'Uploading…'}</p>
                <span className="text-xs text-ink-muted">{f ? (f.status === 'DONE' ? `${f.bills.length} bill(s)` : f.status === 'FAILED' ? 'Could not read' : `${f.progress}%`) : ''}</span>
              </div>
              {f && f.status !== 'DONE' && f.status !== 'FAILED' && (
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-navy-50">
                  <div className="h-full bg-navy-700 transition-all duration-700" style={{ width: `${Math.max(5, f.progress)}%` }} />
                </div>
              )}
              {f?.status === 'FAILED' && <p className="mt-1 text-xs text-ink-muted">The file could not be read automatically. Open it to enter the bill by hand.</p>}
            </li>
          );
        })}
      </ul>
      {done && bills.length > 0 && (
        <ul className="card mt-4 divide-y divide-line">
          {bills.map((b) => (
            <li key={b.id}>
              <Link href={`/bills/${b.id}`} className="flex min-h-[56px] items-center justify-between px-4 py-2 hover:bg-navy-50/50">
                <span className="text-sm font-medium">{b.vendorName ?? 'Vendor not read'}{b.billNo ? ` · Bill ${b.billNo}` : ''}</span>
                <span className="text-sm font-semibold text-navy-700">Check →</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-5 flex gap-2">
        <Button variant="secondary" onClick={onMore}>
          Scan another
        </Button>
        <Link href={backTo ?? '/bills'} className="btn-ghost">
          {backTo?.startsWith('/purchases') ? 'Back to the purchase' : backTo ? 'Back to the site' : 'All bills'}
        </Link>
      </div>
    </div>
  );
}
