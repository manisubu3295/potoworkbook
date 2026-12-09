'use client';
import clsx from 'clsx';
import { CheckCircle2, AlertTriangle, X } from 'lucide-react';
import { createContext, ReactNode, useCallback, useContext, useRef, useState } from 'react';

interface Toast {
  id: number;
  kind: 'ok' | 'error' | 'info';
  message: string;
  detail?: string;
  undo?: () => void | Promise<void>;
}

const ToastContext = createContext<(t: Omit<Toast, 'id'>) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const idRef = useRef(0);
  const dismiss = (id: number) => setToasts((ts) => ts.filter((t) => t.id !== id));
  const push = useCallback((t: Omit<Toast, 'id'>) => {
    const id = ++idRef.current;
    setToasts((ts) => [...ts.slice(-2), { ...t, id }]);
    setTimeout(() => dismiss(id), t.undo ? 7000 : t.kind === 'error' ? 8000 : 3500);
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-20 z-[60] flex flex-col items-center gap-2 px-3 md:bottom-6 md:items-end md:pr-6">
        {toasts.map((t) => (
          <div
            key={t.id}
            role={t.kind === 'error' ? 'alert' : 'status'}
            className={clsx(
              'pointer-events-auto flex w-full max-w-md animate-fadeUp items-start gap-3 rounded-xl border px-4 py-3 shadow-lift',
              t.kind === 'error' ? 'border-danger/20 bg-white' : 'border-line bg-navy-900 text-white',
            )}
          >
            {t.kind === 'error' ? <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-danger" /> : <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-300" />}
            <div className="min-w-0 flex-1">
              <p className={clsx('text-sm font-medium', t.kind === 'error' && 'text-ink')}>{t.message}</p>
              {t.detail && <p className={clsx('mt-0.5 text-xs', t.kind === 'error' ? 'text-ink-muted' : 'text-navy-100')}>{t.detail}</p>}
            </div>
            {t.undo && (
              <button
                className="min-h-[36px] rounded-md px-3 text-sm font-semibold text-amber-200 hover:bg-white/10"
                onClick={async () => {
                  dismiss(t.id);
                  await t.undo?.();
                }}
              >
                Undo
              </button>
            )}
            <button aria-label="Dismiss" className={clsx('rounded p-1', t.kind === 'error' ? 'text-ink-muted' : 'text-navy-200')} onClick={() => dismiss(t.id)}>
              <X className="h-4 w-4" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const push = useContext(ToastContext);
  return {
    ok: (message: string, opts: { detail?: string; undo?: Toast['undo'] } = {}) => push({ kind: 'ok', message, ...opts }),
    error: (e: unknown) => {
      const err = e as { message?: string; fix?: string };
      push({ kind: 'error', message: err?.message || 'Something went wrong.', detail: err?.fix });
    },
    info: (message: string) => push({ kind: 'info', message }),
  };
}
