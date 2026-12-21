/** Thin fetch wrapper. All calls go through the same-origin /api proxy with the session cookie. */

export class ApiError extends Error {
  status: number;
  fix?: string;
  body: any;
  constructor(status: number, body: any) {
    const msg = Array.isArray(body?.message) ? body.message.join('. ') : body?.message || 'Something went wrong.';
    super(msg);
    this.status = status;
    this.fix = body?.fix;
    this.body = body;
  }
}

export const API_BASE = '/api';

export async function api<T = any>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = { ...(init.headers as Record<string, string>) };
  let body = init.body;
  if (init.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(init.json);
  }
  const send = async () => {
    try {
      return await fetch(`${API_BASE}${path}`, { ...init, headers, body, credentials: 'include' });
    } catch {
      throw new ApiError(0, { message: 'No internet connection.', fix: 'Your work is saved on this phone. Try again when you are back online.' });
    }
  };
  let res = await send();
  // A plain-text 5xx comes from the proxy in front of the API, not from the API itself (the API always answers in
  // JSON). It happens when a connection drops, e.g. as the phone app comes back from the background.
  // Reading again is safe, so a GET is tried once more.
  const method = (init.method ?? 'GET').toUpperCase();
  if (method === 'GET' && res.status >= 500 && !(res.headers.get('content-type') || '').includes('application/json')) {
    await new Promise((r) => setTimeout(r, 400));
    res = await send();
  }
  if (res.status === 401 && typeof window !== 'undefined' && !path.startsWith('/auth/login')) {
    const next = encodeURIComponent(window.location.pathname + window.location.search);
    if (!window.location.pathname.startsWith('/login')) window.location.href = `/login?next=${next}`;
  }
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json().catch(() => null) : await res.text();
  if (!res.ok) throw new ApiError(res.status, typeof data === 'string' ? { message: data } : data);
  return data as T;
}

export const fetcher = (path: string) => api(path);

export async function upload<T = any>(path: string, form: FormData, onProgress?: (pct: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_BASE}${path}`);
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => {
      let data: any = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        data = { message: xhr.responseText };
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new ApiError(xhr.status, data));
    };
    xhr.onerror = () => reject(new ApiError(0, { message: 'Upload failed: no connection.', fix: 'Check your internet and try again.' }));
    xhr.send(form);
  });
}
