'use client';
import { Building2, CalendarRange, ChevronRight, Database, FileStack, History, KeyRound, ScanText, Users } from 'lucide-react';
import Link from 'next/link';
import { useT } from '@/lib/i18n';
import { useSession } from '@/lib/session';
import { PageHeader } from '@/components/ui';

export default function SettingsPage() {
  const t = useT();
  const { can } = useSession();
  const items = [
    { href: '/settings/workspace', icon: CalendarRange, title: 'Financial years', body: 'Which years are offered when people open the app.', show: can('manageDistricts') },
    { href: '/settings/districts', icon: Building2, title: t('districts'), body: 'Codes, next numbers, reset period, header address. Import or export CSV.', show: true },
    { href: '/settings/masters', icon: Database, title: t('masters'), body: 'Organisation, sites, vendors, items, units and tax rates.', show: true },
    { href: '/settings/templates', icon: FileStack, title: t('templates'), body: 'Design the PO / WO header with live preview.', show: can('manageTemplates') },
    { href: '/settings/extraction', icon: ScanText, title: t('extraction'), body: 'Reading mode, AI switch, tolerance and accuracy dashboard.', show: can('masters') },
    { href: '/settings/users', icon: Users, title: t('users'), body: 'People, roles and their districts.', show: can('manageUsers') },
    { href: '/audit', icon: History, title: t('audit'), body: 'Every create, edit, approval, export and login.', show: can('audit') },
    { href: '/settings/account', icon: KeyRound, title: 'My account', body: 'Password, two-step sign-in and language.', show: true },
  ].filter((i) => i.show);
  return (
    <div className="animate-fadeUp">
      <PageHeader title={t('settings')} />
      <ul className="card divide-y divide-line">
        {items.map((i) => (
          <li key={i.href}>
            <Link href={i.href} className="flex min-h-[64px] items-center gap-4 px-4 py-3 hover:bg-navy-50/50">
              <i.icon className="h-5 w-5 shrink-0 text-navy-700" />
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{i.title}</span>
                <span className="block text-sm text-ink-muted">{i.body}</span>
              </span>
              <ChevronRight className="h-5 w-5 text-ink-faint" />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
