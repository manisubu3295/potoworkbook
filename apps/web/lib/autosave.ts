'use client';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from './api';
import { clearDraft, saveDraft } from './offline';

export type SaveState = 'saved' | 'saving' | 'offline' | 'error';

/**
 * Debounced auto-save: every change is kept on the device at once, then sent to the server.
 * `dirty` must be set by the caller when the user changes something.
 */
export function useAutosave<T>(key: string, url: string, body: (v: T) => unknown, value: T, enabled: boolean, onSaved?: (r: any) => void) {
  const dirty = useRef(false);
  const [state, setState] = useState<SaveState>('saved');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!dirty.current || !enabled) return;
    saveDraft(key, value);
    setState('saving');
    const h = setTimeout(async () => {
      try {
        const r = await api(url, { method: 'PUT', json: body(value) });
        dirty.current = false;
        await clearDraft(key);
        setState('saved');
        setError(null);
        onSaved?.(r);
      } catch (e) {
        if (e instanceof ApiError && e.status === 0) setState('offline');
        else {
          setState('error');
          setError(e instanceof ApiError ? `${e.message}${e.fix ? ' ' + e.fix : ''}` : 'Not saved');
        }
      }
    }, 1000);
    return () => clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, enabled, key, url]);
  return {
    state,
    error,
    markDirty: () => {
      dirty.current = true;
    },
    isDirty: () => dirty.current,
  };
}

export const saveLabel = (s: SaveState) => (s === 'saving' ? 'Saving…' : s === 'offline' ? 'Offline — saved on this phone' : s === 'error' ? 'Not saved' : 'All changes saved');
