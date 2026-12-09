'use client';
import clsx from 'clsx';
import { AlertTriangle, CheckCircle2, CircleSlash, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import useSWR from 'swr';
import { api, fetcher } from '@/lib/api';
import { useSession } from '@/lib/session';
import { useToast } from '@/components/toast';
import { Button, EmptyState, Field, NumberInput, PageHeader, Skeleton } from '@/components/ui';

type Mode = 'RULES_ONLY' | 'RULES_THEN_AI' | 'AI_ONLY' | 'MANUAL';
type Engine = 'TESSERACT' | 'AUTO' | 'GOOGLE_VISION';
interface Settings {
  mode: Mode;
  tolerance: number;
  confidenceThreshold: number;
  aiEnabled: boolean;
  ocrEngine: Engine;
}
interface Status {
  settings: Settings;
  extractorOnline: boolean;
  tesseract: boolean;
  googleVision: boolean;
  googleVisionEndpoint: string | null;
  ai: boolean;
  aiModel: string;
  warnings: string[];
  queue: { inline: boolean; workers: number; waiting: number; active: number; failed: number } | null;
}
interface Stats {
  days: number;
  bills: number;
  attempts: { path: string; gateOk: boolean; count: number; avgMs: number }[];
  finalPath: { path: string; count: number }[];
  reviewed: number;
  reviewedWithoutEdits: number;
  correctionsByGroup: Record<string, number>;
  topCorrectedFields: { field: string; n: number }[];
  aiTokens: { input: number; output: number };
  ocrEngines: Record<string, number>;
}

const MODES: { value: Mode; title: string; body: string }[] = [
  { value: 'RULES_THEN_AI', title: 'Rules, then AI (recommended)', body: 'Read the bill locally. Only bills whose totals do not add up go to the AI reader.' },
  { value: 'RULES_ONLY', title: 'Rules only', body: 'Nothing leaves the server. Bills that fail the check open for typing.' },
  { value: 'AI_ONLY', title: 'AI for every bill', body: 'Every bill goes to the AI reader. Highest cost.' },
  { value: 'MANUAL', title: 'Manual entry', body: 'Do not read bills automatically; staff type every bill.' },
];
const ENGINES: { value: Engine; title: string; body: string }[] = [
  { value: 'TESSERACT', title: 'Tesseract (local)', body: 'Free. Scans are read on your server; nothing leaves it.' },
  { value: 'AUTO', title: 'Tesseract, then Google Vision', body: 'Only pages of bills that fail the check are sent to Google Vision. Low cost.' },
  { value: 'GOOGLE_VISION', title: 'Google Vision for every scan', body: 'Best for phone photos. Every scanned page is sent to Google (outside India).' },
];
const PATH_NAME: Record<string, string> = { RULES: 'PDF / Word text', OCR: 'Scan (OCR)', AI: 'AI reader', MANUAL: 'Typed by staff' };

/** S19: how bills are read, and how well. */
export default function ExtractionSettingsPage() {
  const toast = useToast();
  const { can } = useSession();
  const { data: status, mutate: refreshStatus, isValidating } = useSWR<Status>('/extraction/status', fetcher);
  const [days, setDays] = useState(30);
  const { data: stats } = useSWR<Stats>(`/extraction/stats?days=${days}`, fetcher);
  const [form, setForm] = useState<Settings | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (status && !form) setForm(status.settings);
  }, [status, form]);

  if (!can('masters')) return <EmptyState title="Admins only" body="Ask an admin to change how bills are read." />;
  if (!status || !form) return <Skeleton className="h-96" />;

  const changed = JSON.stringify(form) !== JSON.stringify(status.settings);
  async function save() {
    setSaving(true);
    try {
      await api('/settings/extraction', { method: 'PUT', json: form });
      await refreshStatus();
      setForm(null);
      toast.ok('Reading settings saved');
    } catch (e) {
      toast.error(e);
    } finally {
      setSaving(false);
    }
  }

  const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 1000) / 10}%` : '—');
  const finalTotal = stats?.finalPath.reduce((s, p) => s + p.count, 0) ?? 0;
  return (
    <div className="mx-auto max-w-3xl space-y-5 pb-24">
      <PageHeader title="Bill reading" subtitle="How bills are read, which services are used, and how accurate it has been." />

      {/* engine health */}
      <section className="card p-4">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="h-section">Services</h2>
          <Button variant="ghost" className="min-h-[36px]" onClick={() => refreshStatus()} loading={isValidating}>
            <RefreshCw className="h-4 w-4" /> Check again
          </Button>
        </div>
        <ul className="grid gap-2 sm:grid-cols-2">
          <Health ok={status.extractorOnline} label="Reader service" detail={status.extractorOnline ? 'Online' : 'Not reachable: uploads will wait and retry'} />
          <Health
            ok={!!status.queue && (status.queue.inline || status.queue.workers > 0)}
            label="Reading worker"
            detail={!status.queue ? 'Queue not reachable' : status.queue.inline ? 'Runs inside the API' : `${status.queue.workers} running · ${status.queue.waiting} waiting · ${status.queue.active} reading now`}
          />
          <Health ok={status.tesseract} label="Tesseract OCR (English + Tamil)" detail={status.tesseract ? 'Ready' : 'Not available'} />
          <Health
            ok={status.googleVision}
            off={!status.googleVision}
            label="Google Vision OCR"
            detail={status.googleVision ? `Configured · ${status.googleVisionEndpoint}` : 'Not configured: set GOOGLE_VISION_API_KEY for the extractor service'}
          />
          <Health ok={status.ai} off={!status.ai} label="AI reader (Claude)" detail={status.ai ? `Ready · ${status.aiModel}` : 'Not configured: set ANTHROPIC_API_KEY for the API and worker'} />
        </ul>
        {status.warnings.map((w) => (
          <p key={w} className="mt-3 flex gap-2 rounded-lg bg-attention-bg px-3 py-2 text-sm">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-attention" /> {w}
          </p>
        ))}
      </section>

      {/* settings */}
      <section className="card space-y-5 p-4">
        <Choice title="Reading mode" value={form.mode} options={MODES} onChange={(mode) => setForm({ ...form, mode })} />
        <Choice
          title="OCR engine for scans and photos"
          value={form.ocrEngine}
          options={ENGINES.map((e) => ({ ...e, disabled: e.value !== 'TESSERACT' && !status.googleVision, note: e.value !== 'TESSERACT' && !status.googleVision ? 'Needs a Google Vision key' : undefined }))}
          onChange={(ocrEngine) => setForm({ ...form, ocrEngine })}
        />
        {form.ocrEngine !== 'TESSERACT' && (
          <p className="rounded-lg border border-line bg-navy-50/50 px-3 py-2 text-xs text-ink-soft">
            Privacy: Google Vision has no India-region endpoint. Page images are sent to Google for reading and, per Google’s terms, not kept after the request. Confirm the client agrees before switching this on.
          </p>
        )}
        <label className="flex min-h-[44px] items-start gap-3">
          <input type="checkbox" className="mt-1 h-5 w-5" checked={form.aiEnabled} onChange={(e) => setForm({ ...form, aiEnabled: e.target.checked })} />
          <span>
            <span className="block text-sm font-semibold">Allow the AI reader</span>
            <span className="help">Switch off to keep every bill on your own server. Bills that fail the check then open for typing.</span>
          </span>
        </label>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Total tolerance ₹" help="Recomputed total may differ from the printed total by this much and still pass.">
            <NumberInput value={form.tolerance} onChange={(v) => setForm({ ...form, tolerance: v ?? 1 })} />
          </Field>
          <Field label="Highlight fields below confidence" help="0.8 means fields read with less than 80% confidence are shown in amber.">
            <NumberInput decimals={2} value={form.confidenceThreshold} onChange={(v) => setForm({ ...form, confidenceThreshold: Math.min(1, Math.max(0, v ?? 0.8)) })} />
          </Field>
        </div>
        <div className="flex justify-end gap-2">
          {changed && (
            <Button variant="ghost" onClick={() => setForm(status.settings)}>
              Discard
            </Button>
          )}
          <Button disabled={!changed} loading={saving} onClick={save}>
            Save reading settings
          </Button>
        </div>
      </section>

      {/* accuracy */}
      <section className="card p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="h-section">Accuracy</h2>
          <select aria-label="Period" className="input w-auto" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {[7, 30, 90, 365].map((d) => (
              <option key={d} value={d}>
                Last {d} days
              </option>
            ))}
          </select>
        </div>
        {!stats ? (
          <Skeleton className="h-40" />
        ) : !stats.bills ? (
          <p className="text-sm text-ink-muted">No bills read in this period yet.</p>
        ) : (
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Stat label="Bills read" value={String(stats.bills)} />
              <Stat label="Checked by staff" value={String(stats.reviewed)} />
              <Stat label="Checked with no edits" value={pct(stats.reviewedWithoutEdits, stats.reviewed)} />
              <Stat label="Needed the AI reader" value={pct(stats.finalPath.find((p) => p.path === 'AI')?.count ?? 0, finalTotal)} />
            </div>
            <div>
              <h3 className="mb-2 text-sm font-semibold">How bills were finally read</h3>
              <ul className="space-y-1.5">
                {stats.finalPath.map((p) => (
                  <li key={p.path} className="grid grid-cols-[140px_1fr_60px] items-center gap-2 text-sm">
                    <span>{PATH_NAME[p.path] ?? p.path}</span>
                    <span className="h-2 overflow-hidden rounded-full bg-navy-50">
                      <span className="block h-full bg-navy-600" style={{ width: pct(p.count, finalTotal) }} />
                    </span>
                    <span className="text-right tabular-nums text-ink-muted">{p.count}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="overflow-x-auto">
              <h3 className="mb-2 text-sm font-semibold">Each reading attempt</h3>
              <table className="table-base">
                <thead>
                  <tr>
                    <th>Path</th>
                    <th className="!text-right">Attempts</th>
                    <th className="!text-right">Passed check</th>
                    <th className="!text-right">Avg time</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(
                    stats.attempts.reduce<Record<string, { n: number; ok: number; ms: number }>>((m, a) => {
                      const r = (m[a.path] ??= { n: 0, ok: 0, ms: 0 });
                      r.ms = (r.ms * r.n + a.avgMs * a.count) / (r.n + a.count);
                      r.n += a.count;
                      if (a.gateOk) r.ok += a.count;
                      return m;
                    }, {}),
                  ).map(([path, r]) => (
                    <tr key={path}>
                      <td>{PATH_NAME[path] ?? path}</td>
                      <td className="text-right tabular-nums">{r.n}</td>
                      <td className="text-right tabular-nums">{pct(r.ok, r.n)}</td>
                      <td className="text-right tabular-nums">{(r.ms / 1000).toFixed(1)} s</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {Object.keys(stats.ocrEngines).length > 0 && (
                <p className="help mt-2">
                  OCR engines used: {Object.entries(stats.ocrEngines).map(([e, n]) => `${e === 'google' ? 'Google Vision' : e === 'tesseract' ? 'Tesseract' : e} ${n}`).join(' · ')}
                </p>
              )}
              {stats.aiTokens.input > 0 && <p className="help">AI tokens: {stats.aiTokens.input.toLocaleString('en-IN')} in, {stats.aiTokens.output.toLocaleString('en-IN')} out.</p>}
            </div>
            {stats.topCorrectedFields.length > 0 && (
              <div>
                <h3 className="mb-2 text-sm font-semibold">Fields staff corrected most</h3>
                <ul className="flex flex-wrap gap-2">
                  {stats.topCorrectedFields.map((f) => (
                    <li key={f.field} className="chip bg-navy-50 text-navy-800">
                      {f.field.replace('header.', '').replace('lines.*.', 'line ')} · {f.n}
                    </li>
                  ))}
                </ul>
                <p className="help mt-2">Corrections are remembered per vendor and used as hints the next time that vendor’s bill is read.</p>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

function Health({ ok, off, label, detail }: { ok: boolean; off?: boolean; label: string; detail: string }) {
  const Icon = ok ? CheckCircle2 : off ? CircleSlash : AlertTriangle;
  return (
    <li className="flex gap-2 rounded-lg border border-line px-3 py-2">
      <Icon className={clsx('mt-0.5 h-4 w-4 shrink-0', ok ? 'text-ok' : off ? 'text-ink-faint' : 'text-danger')} aria-hidden />
      <span className="min-w-0">
        <span className="block text-sm font-medium">{label}</span>
        <span className="block break-words text-xs text-ink-muted">{detail}</span>
      </span>
    </li>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-navy-50/60 px-3 py-2">
      <p className="text-xs text-ink-muted">{label}</p>
      <p className="text-lg font-semibold tabular-nums text-navy-900">{value}</p>
    </div>
  );
}

function Choice<T extends string>({
  title,
  value,
  options,
  onChange,
}: {
  title: string;
  value: T;
  options: { value: T; title: string; body: string; disabled?: boolean; note?: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <fieldset>
      <legend className="h-section mb-2">{title}</legend>
      <div className="grid gap-2">
        {options.map((o) => (
          <label
            key={o.value}
            className={clsx(
              'flex min-h-[56px] cursor-pointer items-start gap-3 rounded-lg border px-3 py-2',
              value === o.value ? 'border-navy-600 bg-navy-50 ring-1 ring-navy-600' : 'border-line',
              o.disabled && 'cursor-not-allowed opacity-60',
            )}
          >
            <input type="radio" className="mt-1 h-4 w-4" checked={value === o.value} disabled={o.disabled && value !== o.value} onChange={() => onChange(o.value)} />
            <span>
              <span className="block text-sm font-semibold">{o.title}</span>
              <span className="block text-xs text-ink-muted">{o.body}</span>
              {o.note && <span className="block text-xs font-medium text-attention">{o.note}</span>}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
