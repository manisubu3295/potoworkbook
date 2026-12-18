'use client';
import { ArrowDown, ArrowUp, ListOrdered, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { FILE_SECTION_KEYS, FILE_SECTION_LABELS } from '@pow/core';
import type { FileSection, FileSectionKey } from '@pow/core';
import { api } from '@/lib/api';
import { useToast } from '@/components/toast';
import { Button, Modal } from '@/components/ui';

const usual = (): FileSection[] => FILE_SECTION_KEYS.map((key) => ({ key, show: true }));

/** Every known section once, in the saved order; new sections are added at the end. */
function complete(saved: FileSection[] | null | undefined): FileSection[] {
  const out = (saved ?? []).filter((s) => (FILE_SECTION_KEYS as readonly string[]).includes(s.key));
  for (const key of FILE_SECTION_KEYS) if (!out.some((s) => s.key === key)) out.push({ key, show: true });
  return out;
}

/**
 * "Arrange reports": before downloading the purchase file, put its sections in any order and leave some out.
 * Saved on the order, so every later download (PDF) follows it. Sections a purchase does not have are skipped.
 */
export function ArrangeReports({ orderId, saved: given, canArrange, onSaved }: { orderId: string; saved?: FileSection[] | null; canArrange: boolean; onSaved?: (s: FileSection[]) => void }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  // undefined: not known on this page; read from the order when the dialog opens
  const [loaded, setLoaded] = useState<FileSection[] | null | undefined>(undefined);
  const saved = given !== undefined ? given : loaded;
  const [list, setList] = useState<FileSection[]>(() => complete(saved));
  const [busy, setBusy] = useState(false);
  const changed = !!saved?.length;
  const openDialog = async () => {
    let current = saved;
    if (current === undefined) {
      try {
        const o = await api<{ content?: { fileSections?: FileSection[] | null } }>(`/orders/${orderId}`);
        current = o.content?.fileSections ?? null;
        setLoaded(current);
      } catch (e) {
        return toast.error(e);
      }
    }
    setList(complete(current));
    setOpen(true);
  };
  if (!canArrange) return null;

  const move = (i: number, by: -1 | 1) =>
    setList((l) => {
      const j = i + by;
      if (j < 0 || j >= l.length) return l;
      const next = [...l];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  const toggle = (key: FileSectionKey) => setList((l) => l.map((s) => (s.key === key ? { ...s, show: !s.show } : s)));
  const save = async (sections: FileSection[] | null) => {
    if (sections && !sections.some((s) => s.show)) return toast.error(new Error('Leave at least one section switched on.'));
    setBusy(true);
    try {
      const r = await api<{ sections: FileSection[] | null }>(`/orders/${orderId}/file-sections`, { method: 'PUT', json: { sections } });
      setLoaded(r.sections ?? null);
      onSaved?.(r.sections ?? []);
      toast.ok(sections ? 'Report order saved' : 'Back to the usual order');
      setOpen(false);
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button variant="secondary" onClick={openDialog}>
        <ListOrdered className="h-4 w-4" /> Arrange reports{changed ? ' (changed)' : ''}
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Arrange reports"
        footer={
          <>
            <Button variant="ghost" disabled={busy} onClick={() => save(null)}>
              <RotateCcw className="h-4 w-4" /> Usual order
            </Button>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button loading={busy} onClick={() => save(list)}>
              Save order
            </Button>
          </>
        }
      >
        <p className="help mb-3">The PDF prints the sections from top to bottom. Untick a section to leave it out. A section this purchase does not have is skipped.</p>
        <ol className="divide-y divide-line rounded-lg border border-line">
          {list.map((s, i) => (
            <li key={s.key} className="flex min-h-[52px] items-center gap-2 px-3">
              <span className="w-5 text-xs text-ink-faint tabular-nums">{i + 1}.</span>
              <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-sm">
                <input type="checkbox" className="h-5 w-5 accent-navy-800" checked={s.show} onChange={() => toggle(s.key)} />
                <span className={s.show ? '' : 'text-ink-muted line-through'}>{FILE_SECTION_LABELS[s.key]}</span>
              </label>
              <button aria-label={`Move ${FILE_SECTION_LABELS[s.key]} up`} className="rounded-lg p-2.5 text-navy-700 hover:bg-navy-50 disabled:opacity-30" disabled={i === 0} onClick={() => move(i, -1)}>
                <ArrowUp className="h-4 w-4" />
              </button>
              <button aria-label={`Move ${FILE_SECTION_LABELS[s.key]} down`} className="rounded-lg p-2.5 text-navy-700 hover:bg-navy-50 disabled:opacity-30" disabled={i === list.length - 1} onClick={() => move(i, 1)}>
                <ArrowDown className="h-4 w-4" />
              </button>
            </li>
          ))}
        </ol>
        {list.every((s, i) => s.show && s.key === usual()[i].key) && <p className="help mt-2">This is the usual order.</p>}
      </Modal>
    </>
  );
}
