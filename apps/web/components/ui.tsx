'use client';
import clsx from 'clsx';
import { Check, ChevronDown, Inbox, Loader2, Search, X } from 'lucide-react';
import { ButtonHTMLAttributes, cloneElement, forwardRef, InputHTMLAttributes, isValidElement, ReactElement, ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export function Button({
  variant = 'primary',
  loading,
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger'; loading?: boolean }) {
  return (
    <button className={clsx(`btn-${variant}`, className)} disabled={loading || rest.disabled} {...rest}>
      {loading && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
      {children}
    </button>
  );
}

export function Field({
  label,
  help,
  error,
  children,
  className,
  htmlFor,
}: {
  label: ReactNode;
  help?: ReactNode;
  error?: string | null;
  children: ReactNode;
  className?: string;
  htmlFor?: string;
}) {
  // link the label and the help text to a single native control automatically (screen readers, getByLabel)
  const auto = useId();
  const native = !htmlFor && isValidElement(children) && ((typeof children.type === 'string' && ['input', 'textarea', 'select'].includes(children.type)) || children.type === Input || children.type === NumberInput);
  const child = native ? (children as ReactElement<any>) : null;
  const id = htmlFor ?? (child ? child.props.id ?? `f${auto}` : undefined);
  const helpId = error || help ? `h${auto}` : undefined;
  const content = child ? cloneElement(child, { id, 'aria-describedby': child.props['aria-describedby'] ?? helpId, 'aria-invalid': error ? true : child.props['aria-invalid'] }) : children;
  return (
    <div className={className}>
      <label className="label" htmlFor={id}>
        {label}
      </label>
      {content}
      {error ? (
        <p id={helpId} className="mt-1 text-xs font-medium text-danger">
          {error}
        </p>
      ) : help ? (
        <p id={helpId} className="help">
          {help}
        </p>
      ) : null}
    </div>
  );
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { attention?: boolean }>(function Input(
  { className, attention, ...rest },
  ref,
) {
  return <input ref={ref} className={clsx('input', attention && 'input-attention', className)} {...rest} />;
});

/** Money / quantity input: numeric keypad on phones, keeps the raw text while typing. */
export function NumberInput({
  value,
  onChange,
  decimals = 2,
  className,
  attention,
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> & {
  value: number | null | undefined;
  onChange: (v: number | null) => void;
  decimals?: number;
  attention?: boolean;
}) {
  const [text, setText] = useState(value == null ? '' : String(value));
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(value == null ? '' : String(value));
  }, [value]);
  return (
    <input
      inputMode="decimal"
      className={clsx('input text-right tabular-nums', attention && 'input-attention', className)}
      value={text}
      onFocus={() => (focused.current = true)}
      onBlur={() => {
        focused.current = false;
        setText(value == null ? '' : String(value));
      }}
      onChange={(e) => {
        const t = e.target.value.replace(/[^0-9.\-]/g, '');
        setText(t);
        if (t === '' || t === '-') onChange(null);
        else if (!isNaN(Number(t))) onChange(Math.round(Number(t) * 10 ** decimals) / 10 ** decimals);
      }}
      {...rest}
    />
  );
}

export interface Option {
  value: string;
  label: string;
  hint?: string;
}

/** Searchable dropdown (combobox) with large touch targets. */
export function SearchSelect({
  value,
  onChange,
  options,
  placeholder = 'Select…',
  onCreate,
  createLabel,
  disabled,
  attention,
  id,
  ariaLabel,
}: {
  value: string | null | undefined;
  onChange: (v: string) => void;
  options: Option[];
  placeholder?: string;
  onCreate?: (text: string) => void;
  createLabel?: (text: string) => string;
  disabled?: boolean;
  attention?: boolean;
  id?: string;
  ariaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const listId = useId();
  const selected = options.find((o) => o.value === value);
  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return options.slice(0, 200);
    return options.filter((o) => o.label.toLowerCase().includes(s) || o.hint?.toLowerCase().includes(s)).slice(0, 200);
  }, [q, options]);

  useEffect(() => {
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const choose = (v: string) => {
    onChange(v);
    setOpen(false);
    setQ('');
  };

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        id={id}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        className={clsx('input flex items-center justify-between text-left', attention && 'input-attention')}
      >
        <span className={clsx('truncate', !selected && 'text-ink-faint')}>{selected ? selected.label : placeholder}</span>
        <ChevronDown className="h-4 w-4 shrink-0 text-ink-muted" />
      </button>
      {open && (
        <div className="absolute z-40 mt-1 w-full min-w-[240px] animate-fadeUp rounded-xl border border-line bg-white shadow-lift">
          <div className="flex items-center gap-2 border-b border-line px-3">
            <Search className="h-4 w-4 text-ink-muted" />
            <input
              autoFocus
              className="min-h-[44px] w-full bg-transparent text-[15px] outline-none"
              placeholder="Type to search"
              value={q}
              aria-controls={listId}
              onChange={(e) => {
                setQ(e.target.value);
                setActive(0);
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') setActive((a) => Math.min(a + 1, filtered.length - 1));
                else if (e.key === 'ArrowUp') setActive((a) => Math.max(a - 1, 0));
                else if (e.key === 'Enter') {
                  e.preventDefault();
                  if (filtered[active]) choose(filtered[active].value);
                  else if (onCreate && q.trim()) {
                    onCreate(q.trim());
                    setOpen(false);
                  }
                } else if (e.key === 'Escape') setOpen(false);
              }}
            />
            {q && (
              <button aria-label="Clear" onClick={() => setQ('')}>
                <X className="h-4 w-4 text-ink-muted" />
              </button>
            )}
          </div>
          <ul id={listId} role="listbox" className="max-h-72 overflow-auto py-1">
            {filtered.map((o, i) => (
              <li
                key={o.value}
                role="option"
                aria-selected={o.value === value}
                onMouseEnter={() => setActive(i)}
                onClick={() => choose(o.value)}
                className={clsx('flex min-h-[44px] cursor-pointer items-center justify-between gap-2 px-3 py-2 text-[15px]', i === active && 'bg-navy-50')}
              >
                <span className="min-w-0">
                  <span className="block truncate">{o.label}</span>
                  {o.hint && <span className="block truncate text-xs text-ink-muted">{o.hint}</span>}
                </span>
                {o.value === value && <Check className="h-4 w-4 text-navy-700" />}
              </li>
            ))}
            {!filtered.length && !onCreate && <li className="px-3 py-3 text-sm text-ink-muted">No match. Try another word.</li>}
            {onCreate && q.trim() && (
              <li
                role="option"
                aria-selected={false}
                onClick={() => {
                  onCreate(q.trim());
                  setOpen(false);
                }}
                className="flex min-h-[44px] cursor-pointer items-center px-3 text-[15px] font-medium text-navy-700 hover:bg-navy-50"
              >
                {createLabel ? createLabel(q.trim()) : `Add "${q.trim()}"`}
              </li>
            )}
          </ul>
        </div>
      )}
    </div>
  );
}

export function EmptyState({ title, body, action, icon }: { title: string; body?: string; action?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="flex flex-col items-center rounded-xl border border-dashed border-line px-6 py-12 text-center">
      <div className="mb-3 rounded-full bg-navy-50 p-3 text-navy-700">{icon ?? <Inbox className="h-6 w-6" />}</div>
      <p className="h-section">{title}</p>
      {body && <p className="mt-1 max-w-sm text-sm text-ink-muted">{body}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={clsx('skeleton', className)} aria-hidden />;
}

export function ListSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div className="space-y-2" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} className="h-16 w-full" />
      ))}
    </div>
  );
}

export function PageHeader({ title, subtitle, actions, back }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; back?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        {back}
        <h1 className="h-page">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-ink-muted">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

const STATUS_STYLE: Record<string, string> = {
  UPLOADED: 'bg-navy-50 text-navy-700',
  EXTRACTING: 'bg-navy-50 text-navy-700',
  NEEDS_REVIEW: 'bg-attention-bg text-attention',
  REVIEWED: 'bg-ok-bg text-ok',
  PO_CREATED: 'bg-navy-100 text-navy-800',
  FAILED: 'bg-danger-bg text-danger',
  DRAFT: 'bg-navy-50 text-navy-700',
  PENDING_APPROVAL: 'bg-attention-bg text-attention',
  APPROVED: 'bg-ok-bg text-ok',
  CANCELLED: 'bg-danger-bg text-danger',
};
const STATUS_LABEL: Record<string, string> = {
  UPLOADED: 'Uploaded',
  EXTRACTING: 'Reading…',
  NEEDS_REVIEW: 'To check',
  REVIEWED: 'Checked',
  PO_CREATED: 'Order created',
  FAILED: 'Could not read',
  DRAFT: 'Draft',
  PENDING_APPROVAL: 'Waiting for approval',
  APPROVED: 'Approved',
  CANCELLED: 'Cancelled',
};

export function StatusBadge({ status }: { status: string }) {
  return <span className={clsx('chip', STATUS_STYLE[status] ?? 'bg-navy-50 text-navy-700')}>{STATUS_LABEL[status] ?? status}</span>;
}

/** Guided steps: Upload, Check bill, Quotation, Order, Done. */
export function Stepper({ step }: { step: 0 | 1 | 2 | 3 | 4 }) {
  const steps = ['Upload', 'Check bill', 'Quotation', 'Order', 'Done'];
  return (
    <nav aria-label="Progress" className="mb-5">
      <div className="mb-2 h-1.5 w-full overflow-hidden rounded-full bg-navy-50">
        <div className="h-full rounded-full bg-navy-700 transition-all duration-500" style={{ width: `${((step + 1) / steps.length) * 100}%` }} />
      </div>
      <ol className="flex justify-between text-xs">
        {steps.map((s, i) => (
          <li key={s} aria-current={i === step ? 'step' : undefined} className={clsx(i === step ? 'font-semibold text-navy-800' : i < step ? 'text-ink-soft' : 'text-ink-faint')}>
            {i + 1}. {s}
          </li>
        ))}
      </ol>
    </nav>
  );
}

export function Modal({ open, onClose, title, children, footer }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open || typeof document === 'undefined') return null;
  // rendered at the root so an animated (transformed) page cannot clip or offset it
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-navy-950/40 p-0 sm:items-center sm:p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
        className="max-h-[92vh] w-full max-w-lg animate-fadeUp overflow-auto rounded-t-2xl bg-white shadow-lift sm:rounded-2xl"
      >
        <div className="flex items-center justify-between border-b border-line px-5 py-4">
          <h2 className="h-section">{title}</h2>
          <button aria-label="Close" className="rounded-md p-2 text-ink-muted hover:bg-navy-50" onClick={onClose}>
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="px-5 py-4">{children}</div>
        {footer && <div className="flex justify-end gap-2 border-t border-line px-5 py-3 safe-bottom">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

/** Confirmation only for irreversible actions; may require a reason. */
export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  danger,
  requireReason,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  requireReason?: boolean;
  onConfirm: (reason: string) => Promise<void> | void;
  onClose: () => void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Go back
          </Button>
          <Button
            variant={danger ? 'danger' : 'primary'}
            loading={busy}
            disabled={requireReason && reason.trim().length < 3}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm(reason.trim());
                setReason('');
              } finally {
                setBusy(false);
              }
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="text-sm text-ink-soft">{body}</div>
      {requireReason && (
        <Field label="Reason" help="Required. This is stored in the audit log." className="mt-4">
          <textarea className="input min-h-[88px]" value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      )}
    </Modal>
  );
}

export function Money({ value, className }: { value: number | string | null | undefined; className?: string }) {
  const n = value == null || value === '' ? null : Number(value);
  if (n == null || isNaN(n)) return <span className={className}>—</span>;
  const s = n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return <span className={clsx('tabular-nums', className)}>₹ {s}</span>;
}
