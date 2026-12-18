'use client';
import { createContext, ReactNode, useCallback, useContext, useMemo } from 'react';
import useSWR from 'swr';
import { api, fetcher } from './api';
import { Lang, LangContext } from './i18n';

export type Role = 'SUPER_ADMIN' | 'ADMIN' | 'STAFF' | 'VIEWER';

export interface Me {
  id: string;
  email: string;
  name: string;
  role: Role;
  language: Lang;
  prefs: Record<string, any>;
  tourDone: boolean;
  totpEnabled: boolean;
  districts: { id: string; name: string; nameTa?: string | null; code: string; entityId: string; stateCode: string }[];
}

interface SessionValue {
  me: Me | undefined;
  loading: boolean;
  can: (action: Action) => boolean;
  rememberPrefs: (prefs: Record<string, any>) => Promise<void>;
  setLanguage: (lang: Lang) => Promise<void>;
  refresh: () => void;
}

/** Mirrors the server permission table (section 2). The server re-checks every call. */
export type Action =
  | 'manageUsers'
  | 'manageDistricts'
  | 'manageTemplates'
  | 'upload'
  | 'createDraft'
  | 'approve'
  | 'amend'
  | 'cancel'
  | 'export'
  | 'audit'
  | 'masters'
  | 'editDates';

const MATRIX: Record<Action, Role[]> = {
  manageUsers: ['SUPER_ADMIN', 'ADMIN'],
  manageDistricts: ['SUPER_ADMIN', 'ADMIN'],
  manageTemplates: ['SUPER_ADMIN', 'ADMIN'],
  upload: ['SUPER_ADMIN', 'ADMIN', 'STAFF'],
  createDraft: ['SUPER_ADMIN', 'ADMIN', 'STAFF'],
  approve: ['SUPER_ADMIN', 'ADMIN'],
  amend: ['SUPER_ADMIN', 'ADMIN'],
  cancel: ['SUPER_ADMIN', 'ADMIN'],
  export: ['SUPER_ADMIN', 'ADMIN', 'STAFF', 'VIEWER'],
  audit: ['SUPER_ADMIN', 'ADMIN', 'STAFF', 'VIEWER'],
  masters: ['SUPER_ADMIN', 'ADMIN'],
  // dates (indent, bill, quotation) may be corrected at any stage, after approval too
  editDates: ['SUPER_ADMIN', 'ADMIN', 'STAFF', 'VIEWER'],
};

const SessionContext = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const { data, isLoading, mutate } = useSWR<Me>('/auth/me', fetcher, { revalidateOnFocus: false, shouldRetryOnError: false });
  const can = useCallback((a: Action) => !!data && MATRIX[a].includes(data.role), [data]);
  const rememberPrefs = useCallback(
    async (prefs: Record<string, any>) => {
      const updated = await api<Me>('/auth/me', { method: 'PATCH', json: { prefs } }).catch(() => undefined);
      if (updated) mutate(updated, false);
    },
    [mutate],
  );
  const setLanguage = useCallback(
    async (language: Lang) => {
      const updated = await api<Me>('/auth/me', { method: 'PATCH', json: { language } });
      mutate(updated, false);
    },
    [mutate],
  );
  const value = useMemo(
    () => ({ me: data, loading: isLoading, can, rememberPrefs, setLanguage, refresh: () => mutate() }),
    [data, isLoading, can, rememberPrefs, setLanguage, mutate],
  );
  return (
    <SessionContext.Provider value={value}>
      <LangContext.Provider value={data?.language ?? 'en'}>{children}</LangContext.Provider>
    </SessionContext.Provider>
  );
}

export function useSession() {
  const v = useContext(SessionContext);
  if (!v) throw new Error('useSession outside SessionProvider');
  return v;
}
