'use client';
import { Building2, CalendarRange, ChevronRight, Columns3, Database, FileStack, History, KeyRound, ScanText, Tags, Users } from 'lucide-react';
import Link from 'next/link';
import { useT } from '@/lib/i18n';
import { useSession } from '@/lib/session';
import { PageHeader } from '@/components/ui';

export default function SettingsPage() {
  const t = useT();
  const { can } = useSession();
  const items = [
    { href: '/settings/workspace', icon: CalendarRange, title: 'Financial years', body: 'Which years are offered when people open the app.', show: can('manageDistricts') },
    { href: '/settings/districts', icon: Building2, title: t('districts'), body: 'Districts, their codes and PO header address.', show: true },
    { href: '/settings/masters', icon: Database, title: t('masters'), body: 'Organisation, sites, shops, items, units and GST rates.', show: true },
    { href: '/settings/pf-keywords', icon: Tags, title: 'P&F keywords', body: 'Charge words (freight, L & F, transport…) that make a PO say "Packing & forwarding: Included".', show: true },
    { href: '/settings/templates', icon: FileStack, title: t('templates'), body: 'How the top of the PO and WO looks.', show: can('manageTemplates') },
    { href: '/settings/pdf-fields', icon: Columns3, title: 'PDF fields', body: 'Which columns and parts each PDF prints.', show: true },
    { href: '/settings/extraction', icon: ScanText, title: t('extraction'), body: 'How bills are read, and how well.', show: can('masters') },
    { href: '/settings/users', icon: Users, title: t('users'), body: 'Who can use the app and what they can do.', show: can('manageUsers') },
    { href: '/audit', icon: History, title: t('audit'), body: 'Who did what, and when.', show: can('audit') },
    { href: '/settings/account', icon: KeyRound, title: 'My account', body: 'Password, sign-in and language.', show: true },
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
