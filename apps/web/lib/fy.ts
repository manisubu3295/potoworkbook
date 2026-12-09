'use client';
import useSWR from 'swr';
import { fetcher } from './api';
import { useSession } from './session';

export interface Years {
  options: { label: string; start: number }[];
  current: string;
  settings: { firstFyStart: number; span: number };
}

/** The financial year the user is working in (chosen on entry, remembered per user). */
export function useFy() {
  const { me, rememberPrefs } = useSession();
  const { data: years } = useSWR<Years>(me ? '/workspace/years' : null, fetcher);
  const fy: string | null = me?.prefs?.fy ?? null;
  return { fy, years, setFy: (v: string | null) => rememberPrefs({ fy: v }) };
}
