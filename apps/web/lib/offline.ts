'use client';
import { del, get, keys, set } from 'idb-keyval';

/**
 * On-device storage so work survives a sleeping phone or a dropped network:
 *  - draft:<billId>     review form edits not yet saved to the server
 *  - upload:<id>        files picked while offline, sent when the connection returns
 */
export interface LocalDraft<T> {
  data: T;
  savedAt: number;
}

export const saveDraft = <T>(id: string, data: T) => set(`draft:${id}`, { data, savedAt: Date.now() } as LocalDraft<T>).catch(() => undefined);
export const loadDraft = <T>(id: string) => get<LocalDraft<T>>(`draft:${id}`).catch(() => undefined);
export const clearDraft = (id: string) => del(`draft:${id}`).catch(() => undefined);

export interface QueuedUpload {
  id: string;
  files: { name: string; type: string; data: Blob }[];
  fields: Record<string, string>;
  queuedAt: number;
}

export const queueUpload = (u: QueuedUpload) => set(`upload:${u.id}`, u);
export async function queuedUploads(): Promise<QueuedUpload[]> {
  const ks = (await keys().catch(() => [])) as string[];
  const out: QueuedUpload[] = [];
  for (const k of ks.filter((k) => typeof k === 'string' && k.startsWith('upload:'))) {
    const v = await get<QueuedUpload>(k);
    if (v) out.push(v);
  }
  return out.sort((a, b) => a.queuedAt - b.queuedAt);
}
export const removeQueuedUpload = (id: string) => del(`upload:${id}`);
