'use client';
import { ReactNode, useEffect } from 'react';
import { ToastProvider } from '@/components/toast';

export function Providers({ children }: { children: ReactNode }) {
  useEffect(() => {
    if ('serviceWorker' in navigator && process.env.NODE_ENV === 'production') {
      navigator.serviceWorker.register('/sw.js').catch(() => undefined);
    }
  }, []);
  return <ToastProvider>{children}</ToastProvider>;
}
