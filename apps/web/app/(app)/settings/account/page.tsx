'use client';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';
import { useToast } from '@/components/toast';
import { Button, Field, Input, PageHeader } from '@/components/ui';
import { PushToggle } from '@/components/PushToggle';

export default function AccountPage() {
  const { me, setLanguage, refresh } = useSession();
  const toast = useToast();
  const [pw, setPw] = useState({ current: '', next: '' });
  const [totp, setTotp] = useState<{ secret: string; otpauth: string } | null>(null);
  const [code, setCode] = useState('');
  return (
    <div className="max-w-xl animate-fadeUp space-y-6">
      <PageHeader title="My account" subtitle={me?.email} back={<Link href="/settings" className="mb-1 inline-block text-sm text-navy-700">← Settings</Link>} />
      <section className="card space-y-3 p-5">
        <h2 className="h-section">Language</h2>
        <div className="flex gap-2">
          <Button variant={me?.language === 'en' ? 'primary' : 'secondary'} onClick={() => setLanguage('en')}>English</Button>
          <Button variant={me?.language === 'ta' ? 'primary' : 'secondary'} onClick={() => setLanguage('ta')}>தமிழ்</Button>
        </div>
      </section>
      <section className="card space-y-3 p-5">
        <h2 className="h-section">Notifications on this device</h2>
        <PushToggle />
      </section>
      <section className="card space-y-3 p-5">
        <h2 className="h-section">Change password</h2>
        <Field label="Current password">
          <Input type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />
        </Field>
        <Field label="New password" help="At least 8 characters with letters and numbers.">
          <Input type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />
        </Field>
        <Button
          onClick={async () => {
            try {
              await api('/auth/password', { method: 'POST', json: pw });
              setPw({ current: '', next: '' });
              toast.ok('Password changed');
            } catch (e) {
              toast.error(e);
            }
          }}
        >
          Change password
        </Button>
      </section>
      <section className="card space-y-3 p-5">
        <h2 className="h-section">Two-step sign-in</h2>
        {me?.totpEnabled ? (
          <p className="text-sm text-ok">On. You will be asked for a 6-digit code when signing in.</p>
        ) : totp ? (
          <>
            <p className="text-sm text-ink-soft">Add this key to an authenticator app (Google Authenticator, Microsoft Authenticator), then enter the code it shows.</p>
            <code className="block break-all rounded-lg bg-navy-50 p-3 font-mono text-sm">{totp.secret}</code>
            <Field label="6-digit code">
              <Input inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
            </Field>
            <Button
              onClick={async () => {
                try {
                  await api('/auth/2fa/enable', { method: 'POST', json: { code } });
                  toast.ok('Two-step sign-in is on');
                  refresh();
                } catch (e) {
                  toast.error(e);
                }
              }}
            >
              Turn on
            </Button>
          </>
        ) : (
          <Button variant="secondary" onClick={async () => setTotp(await api('/auth/2fa/setup', { method: 'POST' }))}>
            Set up two-step sign-in
          </Button>
        )}
      </section>
    </div>
  );
}
