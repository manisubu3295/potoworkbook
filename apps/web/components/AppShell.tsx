'use client';
import clsx from 'clsx';
import {
  Bell,
  BookOpenCheck,
  Boxes,
  Camera,
  CheckSquare,
  FileText,
  Home,
  LayoutGrid,
  LogOut,
  ReceiptText,
  Search,
  Settings,
  BarChart3,
  WifiOff,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { ReactNode, useEffect, useState } from 'react';
import useSWR from 'swr';
import { api, fetcher } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { useSession } from '@/lib/session';
import { Modal } from './ui';
import { Tour } from './Tour';

function useOnline() {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    setOnline(navigator.onLine);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
}

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const t = useT();
  const { me, can, setLanguage } = useSession();
  const online = useOnline();
  const [moreOpen, setMoreOpen] = useState(false);
  const { data: unread } = useSWR<{ count: number }>(me ? '/notifications/unread-count' : null, fetcher, { refreshInterval: 60_000, shouldRetryOnError: false });

  const nav = [
    { href: '/', label: t('home'), icon: Home, show: true },
    { href: '/bills', label: t('bills'), icon: ReceiptText, show: true },
    { href: '/orders', label: t('orders'), icon: FileText, show: true },
    { href: '/approvals', label: t('approvals'), icon: CheckSquare, show: can('approve') },
    { href: '/workbook', label: t('workbook'), icon: BookOpenCheck, show: true },
    { href: '/stock', label: t('stock'), icon: Boxes, show: true },
    { href: '/reports', label: t('reports'), icon: BarChart3, show: true },
    { href: '/settings', label: t('settings'), icon: Settings, show: true },
  ].filter((n) => n.show);

  const isActive = (href: string) => (href === '/' ? pathname === '/' || /^\/(sites|purchases|quotations)\//.test(pathname) : pathname.startsWith(href));

  const signOut = async () => {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    router.replace('/login');
  };

  return (
    <div className="min-h-screen bg-white">
      {/* Desktop side navigation */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r border-line bg-white md:flex">
        <div className="flex h-16 items-center gap-2 px-5">
          <div className="grid h-8 w-8 place-items-center rounded-lg bg-navy-800 text-sm font-bold text-white">PO</div>
          <span className="font-semibold text-ink">{t('appName')}</span>
        </div>
        {can('upload') && (
          <div className="px-3 pb-3">
            <Link href="/scan" className="btn-primary w-full">
              <Camera className="h-5 w-5" /> {t('scanBill')}
            </Link>
          </div>
        )}
        <nav className="flex-1 space-y-0.5 px-3" aria-label="Main">
          {nav.map((n) => (
            <Link
              key={n.href}
              href={n.href}
              aria-current={isActive(n.href) ? 'page' : undefined}
              className={clsx(
                'flex min-h-[44px] items-center gap-3 rounded-lg px-3 text-[15px] transition',
                isActive(n.href) ? 'bg-navy-50 font-semibold text-navy-800' : 'text-ink-soft hover:bg-navy-50/60',
              )}
            >
              <n.icon className="h-5 w-5" />
              {n.label}
            </Link>
          ))}
        </nav>
        <div className="border-t border-line p-3 text-sm">
          <p className="truncate px-2 font-medium text-ink">{me?.name}</p>
          <p className="truncate px-2 text-xs text-ink-muted">{me?.role.replace('_', ' ').toLowerCase()}</p>
          <div className="mt-2 flex gap-1">
            <button className="btn-ghost min-h-[36px] flex-1 px-2 text-xs" onClick={() => setLanguage(me?.language === 'ta' ? 'en' : 'ta')}>
              {me?.language === 'ta' ? 'English' : 'தமிழ்'}
            </button>
            <button className="btn-ghost min-h-[36px] flex-1 px-2 text-xs" onClick={signOut}>
              <LogOut className="h-4 w-4" /> {t('signOut')}
            </button>
          </div>
        </div>
      </aside>

      <div className="md:pl-60">
      {/* Top bar */}
      <header className="sticky top-0 z-20 flex h-14 items-center gap-2 border-b border-line bg-white/95 px-4 backdrop-blur md:h-16 md:px-8">
        <div className="flex items-center gap-2 md:hidden">
          <div className="grid h-8 w-8 place-items-center rounded-lg bg-navy-800 text-xs font-bold text-white">PO</div>
        </div>
        <Link href="/search" className="flex min-h-[40px] flex-1 items-center gap-2 rounded-lg border border-line px-3 text-sm text-ink-faint hover:border-navy-200 md:max-w-md">
          <Search className="h-4 w-4 shrink-0" />
          <span className="truncate">
            {t('search')}
            <span className="hidden sm:inline"> PO no., vendor, bill no., item…</span>
          </span>
        </Link>
        <div className="hidden flex-1 md:block" />
        <Link href="/notifications" aria-label="Notifications" className="relative rounded-lg p-2.5 text-ink-soft hover:bg-navy-50">
          <Bell className="h-5 w-5" />
          {!!unread?.count && <span className="absolute right-1.5 top-1.5 h-2.5 w-2.5 rounded-full bg-attention-ring ring-2 ring-white" />}
        </Link>
      </header>

      {!online && (
        <div role="status" className="flex items-center gap-2 bg-attention-bg px-4 py-2 text-sm text-attention">
          <WifiOff className="h-4 w-4" /> {t('offline')}
        </div>
      )}

      <main className="mx-auto max-w-6xl px-4 pb-28 pt-5 md:px-8 md:pb-12">{children}</main>
      </div>

      {/* Phone bottom navigation */}
      <nav aria-label="Main" className="safe-bottom fixed inset-x-0 bottom-0 z-30 border-t border-line bg-white md:hidden">
        <div className="grid grid-cols-5">
          {[nav[0], nav[1]].map((n) => (
            <Link key={n.href} href={n.href} aria-current={isActive(n.href) ? 'page' : undefined} className={clsx('flex min-h-[60px] flex-col items-center justify-center gap-0.5 text-[11px]', isActive(n.href) ? 'font-semibold text-navy-800' : 'text-ink-muted')}>
              <n.icon className="h-5 w-5" />
              {n.label}
            </Link>
          ))}
          {can('upload') ? (
            <Link href="/scan" className="flex flex-col items-center justify-center" aria-label={t('scanBill')}>
              <span className="-mt-5 grid h-14 w-14 place-items-center rounded-full bg-navy-800 text-white shadow-lift ring-4 ring-white">
                <Camera className="h-6 w-6" />
              </span>
              <span className="text-[11px] font-medium text-navy-800">{t('scanBill')}</span>
            </Link>
          ) : (
            <Link href="/workbook" className="flex min-h-[60px] flex-col items-center justify-center gap-0.5 text-[11px] text-ink-muted">
              <BookOpenCheck className="h-5 w-5" />
              {t('workbook')}
            </Link>
          )}
          <Link href="/orders" aria-current={isActive('/orders') ? 'page' : undefined} className={clsx('flex min-h-[60px] flex-col items-center justify-center gap-0.5 text-[11px]', isActive('/orders') ? 'font-semibold text-navy-800' : 'text-ink-muted')}>
            <FileText className="h-5 w-5" />
            {t('orders')}
          </Link>
          <button onClick={() => setMoreOpen(true)} className="flex min-h-[60px] flex-col items-center justify-center gap-0.5 text-[11px] text-ink-muted">
            <LayoutGrid className="h-5 w-5" />
            {t('more')}
          </button>
        </div>
      </nav>

      <Modal open={moreOpen} onClose={() => setMoreOpen(false)} title={t('more')}>
        <div className="grid grid-cols-3 gap-2">
          {nav.slice(3).map((n) => (
            <Link key={n.href} href={n.href} onClick={() => setMoreOpen(false)} className="flex min-h-[80px] flex-col items-center justify-center gap-1 rounded-xl border border-line text-sm text-ink-soft hover:bg-navy-50">
              <n.icon className="h-5 w-5 text-navy-700" />
              {n.label}
            </Link>
          ))}
        </div>
        <div className="mt-4 flex gap-2">
          <button className="btn-secondary flex-1" onClick={() => setLanguage(me?.language === 'ta' ? 'en' : 'ta')}>
            {me?.language === 'ta' ? 'English' : 'தமிழ்'}
          </button>
          <button className="btn-secondary flex-1" onClick={signOut}>
            <LogOut className="h-4 w-4" /> {t('signOut')}
          </button>
        </div>
      </Modal>

      {me && !me.tourDone && <Tour />}
    </div>
  );
}
