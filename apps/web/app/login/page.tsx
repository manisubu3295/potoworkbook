'use client';
import { Archivo } from 'next/font/google';
import { Suspense, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Eye, EyeOff, KeyRound, Loader2, Lock, Mail } from 'lucide-react';
import { displayDate, toLocalIso } from '@pow/core';
import { api, ApiError } from '@/lib/api';

/** Display face for headings on this page only: a firm, signage-like sans that suits building work. */
const archivo = Archivo({ subsets: ['latin'], weight: ['500', '600', '700'], display: 'swap' });

/** The trail every purchase leaves in the app, in order. */
const TRAIL = ['Bill', 'Indent', 'Quotation', 'PO or WO', 'Workbook'];

/** One sign-in field: label above, icon inside on the left, optional control on the right. */
function LoginField({
  id,
  label,
  icon: Icon,
  right,
  ...input
}: React.InputHTMLAttributes<HTMLInputElement> & { id: string; label: string; icon: typeof Mail; right?: React.ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-ink-soft">
        {label}
      </label>
      <div className="group relative">
        <Icon aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 h-[18px] w-[18px] -translate-y-1/2 text-ink-faint transition group-focus-within:text-navy-700" />
        <input
          id={id}
          {...input}
          className="block h-11 sm:h-12 w-full rounded-lg border border-[#d5dbe3] bg-[#f8f9fb] pl-11 pr-12 text-[15px] text-ink outline-none transition placeholder:text-ink-faint hover:border-[#bcc5d1] focus:border-navy-600 focus:bg-white focus:ring-4 focus:ring-navy-100"
        />
        {right && <div className="absolute right-1.5 top-1/2 -translate-y-1/2">{right}</div>}
      </div>
    </div>
  );
}

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [otp, setOtp] = useState('');
  const [needOtp, setNeedOtp] = useState(false);
  const [error, setError] = useState<{ message: string; fix?: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/auth/login', { method: 'POST', json: { email, password, otp: otp || undefined } });
      const next = params.get('next');
      router.replace(next && next.startsWith('/') ? next : '/');
    } catch (err) {
      const e2 = err as ApiError;
      if (e2.body?.otpRequired) setNeedOtp(true);
      setError({ message: e2.message, fix: e2.fix });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-4 sm:space-y-5" noValidate>
      <LoginField id="email" label="Work email" icon={Mail} type="email" autoComplete="username" inputMode="email" required placeholder="name@organisation.org" value={email} onChange={(e) => setEmail(e.target.value)} />
      <LoginField
        id="password"
        label="Password"
        icon={Lock}
        type={show ? 'text' : 'password'}
        autoComplete="current-password"
        required
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        right={
          <button
            type="button"
            onClick={() => setShow((v) => !v)}
            aria-label={show ? 'Hide password' : 'Show password'}
            aria-pressed={show}
            className="grid h-10 w-10 place-items-center rounded-md text-ink-muted transition hover:bg-navy-50 hover:text-navy-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-300"
          >
            {show ? <EyeOff className="h-[18px] w-[18px]" /> : <Eye className="h-[18px] w-[18px]" />}
          </button>
        }
      />
      {needOtp && (
        <div>
          <LoginField id="otp" label="6-digit code" icon={KeyRound} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))} />
          <p className="mt-1.5 text-xs text-ink-muted">From the code app on your phone.</p>
        </div>
      )}
      {error && (
        <div role="alert" className="rounded-lg border border-danger/25 bg-danger-bg px-3.5 py-2.5 text-sm">
          <p className="font-medium text-danger">{error.message}</p>
          {error.fix && <p className="mt-0.5 text-ink-soft">{error.fix}</p>}
        </div>
      )}
      <button
        type="submit"
        disabled={busy}
        className="flex h-11 sm:h-12 w-full items-center justify-center gap-2 rounded-lg bg-navy-800 text-base font-semibold text-white shadow-[0_10px_24px_-12px_rgba(20,38,74,0.8)] transition hover:bg-navy-900 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-navy-200 active:bg-navy-950 disabled:opacity-70"
      >
        {busy && <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />}
        {busy ? 'Signing in' : 'Sign in'}
      </button>
    </form>
  );
}

export default function LoginPage() {
  const today = displayDate(toLocalIso(new Date()));
  return (
    <main className="flex h-[100dvh] flex-col overflow-hidden bg-white text-ink lg:grid lg:grid-cols-[minmax(0,1.15fr)_minmax(460px,0.85fr)]">
      {/* The site: a block building going up, the work every bill in this app pays for */}
      <section className="relative isolate flex h-[24dvh] min-h-[120px] shrink-0 flex-col justify-end overflow-hidden bg-navy-950 text-white lg:h-auto">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/images/login-site.jpg" alt="" aria-hidden="true" className="absolute inset-0 -z-10 h-full w-full object-cover object-center" />
        <div aria-hidden="true" className="absolute inset-0 -z-10 bg-gradient-to-t from-navy-950 via-navy-950/70 to-navy-950/10" />

        <div className="px-6 pb-4 sm:px-10 sm:pb-6 lg:px-14 lg:pb-14 xl:px-20">
          <h1 className={`${archivo.className} max-w-[16ch] text-[1.6rem] font-semibold leading-[1.05] tracking-[-0.01em] sm:text-[2.4rem] lg:text-[3.4rem] [@media(max-height:720px)]:lg:text-[2.6rem]`}>
            Every purchase, from bill to workbook.
          </h1>
          <p className="mt-4 hidden max-w-[52ch] text-[0.95rem] leading-7 text-white/75 lg:block [@media(max-height:720px)]:lg:hidden">
            Upload the shop bill, raise the indent and the order, and the items land in the site&rsquo;s workbook. One file for each purchase, at every site.
          </p>

          {/* The paper trail, in the order it happens */}
          <ol className="mt-8 hidden max-w-xl grid-cols-5 border-t border-white/25 lg:grid" aria-label="How a purchase moves through the app">
            {TRAIL.map((step, i) => (
              <li key={step} className="relative pt-3 text-sm">
                <span aria-hidden="true" className={`absolute -top-[5px] left-0 h-[9px] w-[9px] rounded-full ${i === TRAIL.length - 1 ? 'bg-[#e8a33d]' : 'bg-white'}`} />
                <span className="text-white/90">{step}</span>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* Sign in */}
      <section className="relative flex min-h-0 flex-1 flex-col px-6 pb-3 pt-4 sm:px-12 sm:pb-5 sm:pt-6 lg:h-full lg:px-16 lg:pt-10 xl:px-24 [@media(max-height:720px)]:lg:pt-6">
        {/* brand row */}
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <span aria-hidden="true" className={`${archivo.className} grid h-9 w-9 sm:h-10 sm:w-10 place-items-center rounded-lg bg-navy-800 text-[15px] font-bold tracking-tight text-white`}>
              PO
            </span>
            <span className={`${archivo.className} text-[17px] font-semibold text-navy-900`}>Purchase Register</span>
          </div>
          <span className="hidden text-sm text-ink-muted sm:inline">{today}</span>
        </div>

        <div className="mx-auto flex min-h-0 w-full max-w-[400px] flex-1 flex-col justify-center py-3 sm:py-6">
          <h2 className={`${archivo.className} text-[1.6rem] sm:text-[2rem] font-semibold leading-tight tracking-[-0.01em] text-navy-950`}>Sign in</h2>
          <div className="mt-5 sm:mt-8 [@media(max-height:720px)]:sm:mt-5">
            <Suspense>
              <LoginForm />
            </Suspense>
          </div>
          <p className="mt-5 rounded-lg bg-[#f4f6f9] px-4 py-3 text-sm leading-6 text-ink-muted [@media(max-height:760px)]:hidden">
            Forgot your password or need an account? Ask your administrator. They can reset it from Settings › Users.
          </p>
        </div>

        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-x-6 gap-y-0.5 border-t border-line pt-3 text-xs text-ink-muted">
          <span>
            Built by{' '}
            <a href="https://aadhiraiinnovations.com" target="_blank" rel="noreferrer" className="font-medium text-navy-800 underline decoration-navy-200 underline-offset-4 hover:decoration-navy-800">
              Aadhirai Innovations
            </a>
          </span>
          <span className="flex gap-4">
            <a href="tel:+918508716957" className="hover:text-navy-800">+91 85087 16957</a>
            <a href="tel:+6590356479" className="hover:text-navy-800">+65 9035 6479</a>
          </span>
        </footer>
      </section>
    </main>
  );
}
