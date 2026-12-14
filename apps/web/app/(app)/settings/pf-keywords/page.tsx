'use client';
import { Plus, X } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import useSWR from 'swr';
import { api, fetcher } from '@/lib/api';
import { useSession } from '@/lib/session';
import { useToast } from '@/components/toast';
import { Button, Input, PageHeader, Skeleton } from '@/components/ui';

interface Data {
  keywords: string[];
  defaults: string[];
}

/** Master: charge words that make a PO print "PACKING & FORWARDING : Included". */
export default function PfKeywordsPage() {
  const toast = useToast();
  const { can } = useSession();
  const editable = can('masters');
  const { data, mutate } = useSWR<Data>('/settings/pf-keywords', fetcher);
  const [list, setList] = useState<string[] | null>(null);
  const [word, setWord] = useState('');
  const [saving, setSaving] = useState(false);
  const [applying, setApplying] = useState(false);
  useEffect(() => {
    if (data && !list) setList(data.keywords);
  }, [data, list]);

  if (!data || !list) return <Skeleton className="h-96" />;
  const changed = JSON.stringify(list) !== JSON.stringify(data.keywords);

  const add = () => {
    const w = word.trim();
    if (!w) return;
    const key = w.toLowerCase().replace(/\s+/g, ' ');
    if (!list.some((k) => k.toLowerCase().replace(/\s+/g, ' ') === key)) setList([...list, w]);
    setWord('');
  };

  async function save() {
    setSaving(true);
    try {
      const r = await api<Data>('/settings/pf-keywords', { method: 'PUT', json: { keywords: list } });
      await mutate(r, false);
      setList(r.keywords);
      toast.ok('Keywords saved. New and draft POs use them from now on.');
    } catch (e) {
      toast.error(e);
    } finally {
      setSaving(false);
    }
  }

  async function applyExisting() {
    setApplying(true);
    try {
      const r = await api<{ checked: number; included: number; reverted: number }>('/settings/pf-keywords/apply', { method: 'POST', json: {} });
      toast.ok(`Checked ${r.checked} orders: ${r.included} now "Included"${r.reverted ? `, ${r.reverted} back to "Excluded"` : ''}.`);
    } catch (e) {
      toast.error(e);
    } finally {
      setApplying(false);
    }
  }

  return (
    <div className="animate-fadeUp">
      <PageHeader
        title="P&F keywords"
        subtitle='When a PO has a charge or line with one of these words, its terms print "PACKING & FORWARDING : Included". Otherwise the template value (Excluded) stays.'
        back={
          <Link href="/settings" className="mb-1 inline-block text-sm text-navy-700 hover:underline">
            ‹ Settings
          </Link>
        }
      />

      {!editable && <p className="mb-4 rounded-lg bg-navy-50 px-4 py-3 text-sm text-navy-800">Only an admin can change these.</p>}

      <section className="card p-4">
        <h2 className="h-section">Keywords ({list.length})</h2>
        <p className="mt-1 text-sm text-ink-muted">
          Capitals, spaces and plurals do not matter: &ldquo;L &amp; F&rdquo; also finds &ldquo;L&amp;F charges&rdquo;. Whole words only, so &ldquo;freight&rdquo; does not match inside another word.
        </p>
        <ul className="mt-3 flex flex-wrap gap-2">
          {list.map((k) => (
            <li key={k} className="flex items-center gap-1 rounded-full border border-line bg-navy-50/50 py-1 pl-3 pr-1 text-sm">
              {k}
              {editable && (
                <button type="button" aria-label={`Remove ${k}`} className="rounded-full p-1 hover:bg-navy-100" onClick={() => setList(list.filter((x) => x !== k))}>
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </li>
          ))}
        </ul>
        {editable && (
          <form
            className="mt-4 flex flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              add();
            }}
          >
            <Input className="max-w-xs" placeholder="e.g. lorry hire" value={word} maxLength={60} onChange={(e) => setWord(e.target.value)} aria-label="New keyword" />
            <Button type="submit" variant="secondary" disabled={!word.trim()}>
              <Plus className="h-4 w-4" /> Add
            </Button>
          </form>
        )}
        {editable && (
          <div className="mt-5 flex flex-wrap gap-2">
            <Button onClick={save} loading={saving} disabled={!changed || !list.length}>
              Save keywords
            </Button>
            {changed && (
              <Button variant="ghost" onClick={() => setList(data.keywords)}>
                Undo changes
              </Button>
            )}
            <Button variant="ghost" onClick={() => setList(data.defaults)}>
              Reset to defaults
            </Button>
          </div>
        )}
      </section>

      {editable && (
        <section className="card mt-5 p-4">
          <h2 className="h-section">Existing purchase orders</h2>
          <p className="mt-1 text-sm text-ink-muted">
            New and draft POs follow the saved keywords by themselves. To update POs already made, approved ones included, apply the list to them. Only the P&amp;F term changes; amounts do not. A P&amp;F term someone changed by hand is left as it is.
          </p>
          <Button className="mt-3" variant="secondary" onClick={applyExisting} loading={applying} disabled={changed}>
            Apply to existing POs
          </Button>
          {changed && <p className="mt-2 text-xs text-ink-muted">Save the keywords first.</p>}
        </section>
      )}
    </div>
  );
}
